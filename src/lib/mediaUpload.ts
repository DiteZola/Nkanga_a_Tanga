import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db } from './firebase';
import { cacheResolvedMedia } from './mediaResolver';
import { FAMILY_ID, MAX_IMAGE_UPLOAD_BYTES } from '../types/family';

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const ALLOWED_DOC_TYPES = new Set([...ALLOWED_IMAGE_TYPES, 'application/pdf']);

export interface UploadImageOptions {
  isPublic?: boolean;
}

export function resolveImageMimeType(file: File): string {
  if (ALLOWED_IMAGE_TYPES.has(file.type)) return file.type;
  const lower = (file.name || '').toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return file.type;
}

export function resolveDocumentMimeType(file: File): string {
  if (ALLOWED_DOC_TYPES.has(file.type)) return file.type;
  const lower = (file.name || '').toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  return resolveImageMimeType(file);
}

/**
 * Buffers file bytes into RAM immediately so browser input resets (`e.target.value = ''`)
 * or mobile OS file handle recycling cannot trigger "Não foi possível ler os dados da imagem".
 */
export async function cloneFileToMemory(file: File): Promise<File> {
  const mime = resolveDocumentMimeType(file) || file.type || 'application/octet-stream';
  const buffer = await file.arrayBuffer();
  return new File([buffer], file.name || `ficheiro_${Date.now()}`, {
    type: mime,
    lastModified: file.lastModified || Date.now(),
  });
}

export async function cloneFileListToMemory(files: FileList | File[]): Promise<File[]> {
  const arr = Array.from(files);
  return Promise.all(arr.map((f) => cloneFileToMemory(f)));
}

/**
 * Converts a Blob into a base64 Data URL using ArrayBuffer instead of FileReader
 * to avoid FileReader handle errors on mobile/sandboxed iframes.
 */
export async function blobToDataUrl(blob: Blob, explicitMime?: string): Promise<string> {
  const mime = explicitMime || blob.type || 'image/jpeg';
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

async function decodeImageElement(blob: Blob): Promise<HTMLImageElement> {
  const objUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Falha ao descodificar a fotografia.'));
      el.src = objUrl;
    });
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

async function optimizeImageBlob(
  file: File,
  mimeType: string,
  maxSide = 1920,
  quality = 0.86
): Promise<{ blob: Blob; mimeType: string }> {
  if (mimeType === 'image/gif' && file.size <= 700 * 1024 && maxSide >= 1920) {
    return { blob: file, mimeType };
  }

  try {
    const img = await decodeImageElement(file);
    const origW = img.naturalWidth || img.width;
    const origH = img.naturalHeight || img.height;
    const scale = Math.min(1, maxSide / Math.max(origW, origH, 1));
    const width = Math.max(1, Math.round(origW * scale));
    const height = Math.max(1, Math.round(origH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { blob: file, mimeType };

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const outMime =
      mimeType === 'image/png' && file.size <= 900 * 1024 && maxSide >= 1600
        ? 'image/png'
        : 'image/jpeg';

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), outMime, quality)
    );

    if (blob && blob.size > 0) {
      return { blob, mimeType: outMime };
    }
    return { blob: file, mimeType };
  } catch {
    return { blob: file, mimeType };
  }
}

async function uploadToFirestoreFallback(
  file: File,
  mimeType: string,
  uid: string,
  isPublic: boolean
): Promise<{ url: string; sizeBytes: number }> {
  // Progressive compression passes to stay safely below the 900,000 char Firestore document budget
  const attempts: Array<{ maxSide: number; quality: number }> = [
    { maxSide: 1400, quality: 0.8 },
    { maxSide: 1120, quality: 0.72 },
    { maxSide: 900, quality: 0.62 },
    { maxSide: 720, quality: 0.54 },
  ];

  let finalDataUrl = '';
  let finalMime: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' = 'image/jpeg';

  if (mimeType === 'image/gif' && file.size <= 550 * 1024) {
    const candidate = await blobToDataUrl(file, 'image/gif');
    if (candidate.length <= 860000) {
      finalDataUrl = candidate;
      finalMime = 'image/gif';
    }
  }

  if (!finalDataUrl) {
    for (const preset of attempts) {
      const { blob, mimeType: outMime } = await optimizeImageBlob(
        file,
        mimeType === 'image/gif' ? 'image/jpeg' : mimeType,
        preset.maxSide,
        preset.quality
      );
      const dataUrl = await blobToDataUrl(blob, outMime);
      if (dataUrl.length <= 860000) {
        finalDataUrl = dataUrl;
        finalMime =
          outMime === 'image/png' || outMime === 'image/webp' || outMime === 'image/gif'
            ? outMime
            : 'image/jpeg';
        break;
      }
    }
  }

  if (!finalDataUrl || finalDataUrl.length > 890000) {
    throw new Error(
      'A fotografia continua demasiado pesada após compressão. Escolha uma imagem menor.'
    );
  }

  const mediaId = `med_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await setDoc(doc(db, 'mediaAssets', mediaId), {
    familyId: FAMILY_ID,
    uploaderUid: uid,
    mimeType: finalMime,
    dataUrl: finalDataUrl,
    sizeBytes: finalDataUrl.length,
    isPublic,
    createdAt: serverTimestamp(),
  });

  const url = `fsmedia://${mediaId}`;
  cacheResolvedMedia(url, finalDataUrl);
  return { url, sizeBytes: finalDataUrl.length };
}

export async function uploadFamilyImage(
  inputFile: File,
  options?: UploadImageOptions
): Promise<{ url: string; sizeBytes: number }> {
  let file: File;
  try {
    file = await cloneFileToMemory(inputFile);
  } catch {
    throw new Error(
      'Não foi possível aceder aos bytes desta fotografia. Selecione novamente o ficheiro.'
    );
  }

  const mimeType = resolveImageMimeType(file);
  if (!ALLOWED_IMAGE_TYPES.has(mimeType)) {
    throw new Error('Formato não suportado. Envie uma imagem JPG, PNG, WEBP ou GIF.');
  }
  if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
    throw new Error('A imagem excede o limite máximo permitido de 15 MB.');
  }

  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Precisa de iniciar sessão para enviar imagens.');
  }

  const token = await currentUser.getIdToken();
  const { blob, mimeType: preparedMime } = await optimizeImageBlob(file, mimeType);
  const uploadFile = new File(
    [blob],
    (file.name || 'foto').replace(/\.[^.]+$/, '') +
      (preparedMime === 'image/png' ? '.png' : '.jpg'),
    { type: preparedMime }
  );

  // Attempt 1: Multipart Express upload
  try {
    const formData = new FormData();
    formData.append('image', uploadFile);

    const response = await fetch('/api/media/upload', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: formData,
    });

    if (response.ok) {
      const payload = (await response.json()) as { url?: string; sizeBytes?: number };
      if (payload?.url) {
        return { url: payload.url, sizeBytes: payload.sizeBytes || blob.size };
      }
    } else if (response.status === 413) {
      throw new Error('A fotografia excede o limite de 15 MB.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('15 MB')) {
      throw err;
    }
  }

  // Attempt 2: JSON Base64 Express upload
  try {
    const dataUrl = await blobToDataUrl(blob, preparedMime);
    const fallbackRes = await fetch('/api/media/upload-base64', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ dataUrl }),
    });

    if (fallbackRes.ok) {
      const payload = (await fallbackRes.json()) as { url?: string; sizeBytes?: number };
      if (payload?.url) {
        return { url: payload.url, sizeBytes: payload.sizeBytes || blob.size };
      }
    }
  } catch {
    // Fall through cleanly to Firestore cloud asset fallback
  }

  // Attempt 3: Guaranteed Firestore Cloud Asset fallback (works even if Express upload route is offline)
  return uploadToFirestoreFallback(file, mimeType, currentUser.uid, Boolean(options?.isPublic));
}

export async function uploadFamilyDocument(
  inputFile: File,
  options?: UploadImageOptions
): Promise<{
  url: string;
  sizeBytes: number;
  mimeType: string;
  fileType: 'image' | 'pdf';
}> {
  let file: File;
  try {
    file = await cloneFileToMemory(inputFile);
  } catch {
    throw new Error(
      'Não foi possível ler os bytes deste documento. Selecione novamente o ficheiro.'
    );
  }

  const mimeType = resolveDocumentMimeType(file);
  if (!ALLOWED_DOC_TYPES.has(mimeType)) {
    throw new Error('Formato não suportado. Utilize imagem (JPG, PNG, WEBP, GIF) ou PDF.');
  }
  if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
    throw new Error('O ficheiro excede o limite máximo permitido de 15 MB.');
  }

  if (mimeType !== 'application/pdf') {
    const uploaded = await uploadFamilyImage(file, options);
    return {
      url: uploaded.url,
      sizeBytes: uploaded.sizeBytes,
      mimeType,
      fileType: 'image',
    };
  }

  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Precisa de iniciar sessão para enviar documentos.');
  }
  const token = await currentUser.getIdToken();

  // Attempt 1: Multipart Express upload
  try {
    const formData = new FormData();
    formData.append('file', file);
    const response = await fetch('/api/media/upload', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: formData,
    });
    if (response.ok) {
      const payload = (await response.json()) as { url?: string; sizeBytes?: number };
      if (payload?.url) {
        return {
          url: payload.url,
          sizeBytes: payload.sizeBytes || file.size,
          mimeType: 'application/pdf',
          fileType: 'pdf',
        };
      }
    } else if (response.status === 413) {
      throw new Error('O PDF excede o limite de 15 MB.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('15 MB')) throw err;
  }

  // Attempt 2: JSON Base64 Express upload
  try {
    const dataUrl = await blobToDataUrl(file, 'application/pdf');
    const fallbackRes = await fetch('/api/media/upload-base64', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ dataUrl }),
    });
    if (fallbackRes.ok) {
      const payload = (await fallbackRes.json()) as { url?: string; sizeBytes?: number };
      if (payload?.url) {
        return {
          url: payload.url,
          sizeBytes: payload.sizeBytes || file.size,
          mimeType: 'application/pdf',
          fileType: 'pdf',
        };
      }
    }

    // Attempt 3: Firestore cloud fallback for PDFs <= ~640 KB binary (<= 890k base64 chars)
    if (dataUrl.length <= 890000) {
      const mediaId = `med_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await setDoc(doc(db, 'mediaAssets', mediaId), {
        familyId: FAMILY_ID,
        uploaderUid: currentUser.uid,
        mimeType: 'application/pdf',
        dataUrl,
        sizeBytes: dataUrl.length,
        isPublic: Boolean(options?.isPublic),
        createdAt: serverTimestamp(),
      });
      const url = `fsmedia://${mediaId}`;
      cacheResolvedMedia(url, dataUrl);
      return {
        url,
        sizeBytes: file.size,
        mimeType: 'application/pdf',
        fileType: 'pdf',
      };
    }
  } catch (err) {
    if (err instanceof Error && err.message) {
      // fall through to clear size/network message
    }
  }

  throw new Error(
    'Para PDFs acima de 640 KB sem servidor de ficheiros ativo, comprima o PDF ou envie o documento por imagem.'
  );
}
