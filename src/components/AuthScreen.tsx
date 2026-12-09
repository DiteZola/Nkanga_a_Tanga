import React, { useEffect, useMemo, useState } from 'react';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  getRedirectResult,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  updateProfile,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Home,
  Lock,
  Mail,
  MapPin,
  Phone,
  ShieldCheck,
  User,
  Users,
} from 'lucide-react';
import { defaultEmblemImg, defaultTangaVistaImg } from '../lib/defaultAssets';
import { auth, googleProvider } from '../lib/firebase';
import {
  CachedPersonEntry,
  readCachedFamilyNames,
  readCachedPersonEntries,
  readCachedVillages,
} from '../lib/familyIntelligence';
import {
  classifyFromRegistrationLink,
  getLineageShortLabel,
  inferLineageFromAncestry,
  OriginLinkInput,
} from '../lib/lineage';
import { cloneFileToMemory } from '../lib/mediaUpload';
import {
  isUsernameAvailable,
  isValidUsername,
  normalizeUsernameInput,
  resolveEmailForLogin,
  suggestUsernameFromName,
} from '../lib/usernameIndex';
import {
  readCachedUserAccountByEmail,
  saveOfflineAuthCredential,
  saveOfflineSession,
  verifyOfflineAuthCredential,
} from '../lib/offlineAuth';
import {
  DocumentType,
  MAX_IMAGE_UPLOAD_BYTES,
  sanitizePhoneDigits,
  UserAccount,
} from '../types/family';
import { FamilyImage } from './FamilyImage';
import { LocationCascadeSelect } from './LocationCascadeSelect';
import { SmartSuggestInput, SmartSuggestOption } from './SmartSuggestInput';

export interface PendingRegistrationPayload {
  username?: string;
  displayName: string;
  familyName: string;
  fatherFamilyName?: string;
  motherFamilyName?: string;
  village: string;
  fatherName?: string;
  motherName?: string;
  fatherVillage?: string;
  motherVillage?: string;
  fatherCountry?: string;
  fatherProvince?: string;
  fatherMunicipality?: string;
  motherCountry?: string;
  motherProvince?: string;
  motherMunicipality?: string;
  originLink: OriginLinkInput;
  profileCategory: 'familia' | 'amigo' | 'convidado';
  lineageType:
    | 'familia_materna'
    | 'filho_paterno'
    | 'neto_geracao'
    | 'conjuge'
    | 'amigo'
    | 'convidado';
  birthDate: string;
  gender: 'M' | 'F';
  documentType: DocumentType;
  documentNumber: string;
  phone: string;
  residesInAngola: boolean;
  country: string;
  provinceOrCity: string;
  municipality?: string;
  address: string;
  email: string;
}

export const PENDING_REG_STORAGE_KEY = 'nkanga_pending_registration_v1';
export const PENDING_PHOTO_STORAGE_KEY = 'nkanga_pending_photo_data_v1';
export const PENDING_FATHER_PHOTO_KEY = 'nkanga_pending_father_photo_data_v1';
export const PENDING_MOTHER_PHOTO_KEY = 'nkanga_pending_mother_photo_data_v1';

interface AuthScreenProps {
  initialMode?: 'login' | 'register';
  logoImageUrl?: string;
  onBackToHome?: () => void;
  onOfflineLoginSuccess?: (account: UserAccount) => void;
  pendingVerificationEmail?: string | null;
  onResendVerification?: () => Promise<void>;
  onCheckVerified?: () => Promise<boolean>;
  onSignOutPending?: () => Promise<void>;
}

const ORIGIN_OPTIONS: { value: OriginLinkInput; title: string; hint: string }[] = [
  {
    value: 'mother_nkanga',
    title: 'A minha Mãe é da Família Nkanga – Aldeia Tanga',
    hint: 'Reconhecido como: Família Ne Nkanga (Linhagem Materna)',
  },
  {
    value: 'father_nkanga',
    title: 'O meu Pai é da Família Nkanga – Aldeia Tanga (mãe de outra família/aldeia)',
    hint: 'Reconhecido como: Filho(a) da Família (Ramo Paterno)',
  },
  {
    value: 'father_son_nkanga',
    title: 'O meu Pai ou Mãe é Filho(a) da Família Nkanga – Aldeia Tanga (Avós / Bisavós)',
    hint: 'Reconhecido como: Neto(a) / Gerações Seguintes',
  },
  {
    value: 'spouse_nkanga',
    title: 'Sou Cônjuge de um membro da Família Ne Nkanga',
    hint: 'Reconhecido como: Cônjuge / Agregado Familiar',
  },
  {
    value: 'friend',
    title: 'Sou Amigo(a) da Família (sem linhagem Nkanga – Aldeia Tanga)',
    hint: 'Reconhecido como: Perfil Amigo (Apenas ver, reagir e submeter para aprovação)',
  },
  {
    value: 'guest',
    title: 'Sou Convidado(a) (sem linhagem Nkanga – Aldeia Tanga)',
    hint: 'Reconhecido como: Perfil Convidado (Apenas ver, reagir e submeter para aprovação)',
  },
];

async function fileToCompactDataUrl(rawFile: File): Promise<string> {
  const safeFile = await cloneFileToMemory(rawFile);
  const objUrl = URL.createObjectURL(safeFile);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Formato de imagem inválido'));
      el.src = objUrl;
    });
    const maxDim = 360;
    const origW = img.naturalWidth || img.width || 360;
    const origH = img.naturalHeight || img.height || 360;
    const scale = Math.min(1, maxDim / Math.max(origW, origH, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(origW * scale));
    canvas.height = Math.max(1, Math.round(origH * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Falha ao processar imagem');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.84);
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  initialMode = 'login',
  logoImageUrl,
  onBackToHome,
  pendingVerificationEmail,
  onResendVerification,
  onCheckVerified,
  onSignOutPending,
  onOfflineLoginSuccess,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [isOfflineNet, setIsOfflineNet] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  useEffect(() => {
    const onOnline = () => setIsOfflineNet(false);
    const onOffline = () => setIsOfflineNet(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Full African Family Registration Fields
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [familyName, setFamilyName] = useState('Ne Nkanga');
  const [village, setVillage] = useState('Tanga');
  const [fatherName, setFatherName] = useState('');
  const [fatherFamilyName, setFatherFamilyName] = useState('');
  const [fatherVillage, setFatherVillage] = useState('Tanga');
  const [fatherCountry, setFatherCountry] = useState('Angola');
  const [fatherProvince, setFatherProvince] = useState('Zaire');
  const [fatherMunicipality, setFatherMunicipality] = useState('Nóqui');
  const [fatherPhotoPreview, setFatherPhotoPreview] = useState<string | null>(null);
  const [motherName, setMotherName] = useState('');
  const [motherFamilyName, setMotherFamilyName] = useState('');
  const [motherVillage, setMotherVillage] = useState('Tanga');
  const [motherCountry, setMotherCountry] = useState('Angola');
  const [motherProvince, setMotherProvince] = useState('Zaire');
  const [motherMunicipality, setMotherMunicipality] = useState('Nóqui');
  const [motherPhotoPreview, setMotherPhotoPreview] = useState<string | null>(null);
  const [originLink, setOriginLink] = useState<OriginLinkInput>('mother_nkanga');
  const [birthDate, setBirthDate] = useState('');
  const [gender, setGender] = useState<'M' | 'F'>('M');
  const [documentType, setDocumentType] = useState<DocumentType>('BI');
  const [documentNumber, setDocumentNumber] = useState('');
  const [phone, setPhone] = useState('');
  const [residesInAngola, setResidesInAngola] = useState(true);
  const [country, setCountry] = useState('Angola');
  const [provinceOrCity, setProvinceOrCity] = useState('Luanda');
  const [municipality, setMunicipality] = useState('Luanda');
  const [address, setAddress] = useState('');
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [photoFileName, setPhotoFileName] = useState<string | null>(null);

  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [showGoogleRedirectFallback, setShowGoogleRedirectFallback] = useState(false);
  const [unauthorizedHost, setUnauthorizedHost] = useState<string | null>(null);
  const [copiedHost, setCopiedHost] = useState(false);
  const [verifyingPending, setVerifyingPending] = useState(false);
  const [pendingFeedback, setPendingFeedback] = useState<{
    type: 'error' | 'info';
    text: string;
  } | null>(null);

  const mapAuthErrorMessage = (err: unknown, context: 'google' | 'email_login' | 'email_register') => {
    const code = (err as { code?: string })?.code || '';
    const host =
      typeof window !== 'undefined'
        ? window.location.hostname || window.location.host
        : '';
    const projectId = firebaseConfig.projectId || 'desconhecido';
    setUnauthorizedHost(null);

    if (code === 'auth/popup-closed-by-user') {
      return 'A janela de entrada com Google foi fechada antes de concluir.';
    }
    if (code === 'auth/popup-blocked' || code === 'auth/cancelled-popup-request') {
      setShowGoogleRedirectFallback(true);
      return 'O navegador bloqueou a janela pop-up do Google. Permita pop-ups para este site ou clique em "Entrar com Google (Mesma Janela)" abaixo.';
    }
    if (code === 'auth/unauthorized-domain') {
      if (host) {
        setUnauthorizedHost(host);
      }
      return `O domínio atual (${host}) não está autorizado no Firebase do projeto "${projectId}". Adicione este domínio em Authentication → Settings → Authorized domains no Firebase Console.`;
    }
    if (code === 'auth/operation-not-allowed') {
      if (context === 'google') {
        return `O login com Google não está ativado no projeto Firebase "${projectId}". Verifique Authentication → Sign-in method no Firebase Console.`;
      }
      return `O método E-mail/Senha não está ativado no projeto Firebase "${projectId}". Ative E-mail/Senha no Firebase Console (Authentication → Sign-in method) ou utilize "Entrar com Google" abaixo.`;
    }
    if (code === 'auth/account-exists-with-different-credential') {
      return 'Já existe uma conta com este e-mail associada a outro método de acesso.';
    }
    if (code === 'auth/network-request-failed') {
      return 'Sem ligação estável à internet para concluir a autenticação. Tente novamente.';
    }
    if (code === 'auth/invalid-email') {
      return 'O formato do e-mail ou utilizador está inválido. Verifique e tente novamente.';
    }
    if (code === 'auth/too-many-requests') {
      return 'Demasiadas tentativas seguidas. Aguarde alguns minutos antes de tentar novamente.';
    }
    if (code === 'auth/user-disabled') {
      return 'Esta conta encontra-se desativada. Contacte o Administrador da família.';
    }
    if (code === 'auth/requires-recent-login') {
      return 'Por segurança, volte a iniciar sessão antes de concluir esta ação.';
    }
    if (
      code === 'auth/invalid-credential' ||
      code === 'auth/wrong-password' ||
      code === 'auth/user-not-found'
    ) {
      return 'Utilizador, e-mail ou palavra-passe inválidos. Verifique os dados.';
    }
    if (code === 'auth/email-already-in-use') {
      return 'Este e-mail já possui conta registada. Utilize o separador Entrar.';
    }
    if (code === 'auth/weak-password') {
      return 'A palavra-passe deve ter pelo menos 6 caracteres.';
    }
    if (err instanceof Error && !code && err.message) {
      return err.message;
    }
    if (context === 'google') {
      return `Não foi possível iniciar sessão com Google (${code || 'erro inesperado'}).`;
    }
    return `Falha na autenticação (${code || 'erro inesperado'}).`;
  };

  useEffect(() => {
    let active = true;
    void getRedirectResult(auth).catch((err: unknown) => {
      if (!active) return;
      setErrorMsg(mapAuthErrorMessage(err, 'google'));
    });
    return () => {
      active = false;
    };
  }, []);

  const familyNameSuggestions = useMemo(() => {
    const cached = readCachedFamilyNames();
    return Array.from(new Set(['Ne Nkanga', 'Nkanga', ...cached])).sort((a, b) =>
      a.localeCompare(b)
    );
  }, []);

  const familyNameOptions = useMemo<SmartSuggestOption[]>(
    () =>
      familyNameSuggestions.map((fn) => ({
        value: fn,
        subtitle: fn.toLowerCase().includes('nkanga')
          ? 'Família principal'
          : 'Família registada',
      })),
    [familyNameSuggestions]
  );

  const villageOptions = useMemo<SmartSuggestOption[]>(() => {
    const cached = readCachedVillages();
    const list = Array.from(
      new Set(['Tanga', 'Mbanza Kongo', 'Soyo', 'Nzeto', 'Luanda', 'Nóqui', ...cached])
    ).sort((a, b) => a.localeCompare(b));
    return list.map((v) => ({
      value: v,
      subtitle: v.toLowerCase() === 'tanga' ? 'Aldeia de origem Ne Nkanga' : 'Aldeia / Localidade registada',
    }));
  }, []);

  const personOptions = useMemo<SmartSuggestOption<CachedPersonEntry>[]>(() => {
    const cached = readCachedPersonEntries();
    return cached.map((p) => ({
      value: p.fullName,
      subtitle: `${p.familyName} · Aldeia ${p.originVillage}`,
      badge: getLineageShortLabel(p.lineageType),
      data: p,
    }));
  }, []);

  const fatherPersonOptions = useMemo<SmartSuggestOption<CachedPersonEntry>[]>(
    () => personOptions.filter((opt) => !opt.data || opt.data.gender === 'M'),
    [personOptions]
  );

  const motherPersonOptions = useMemo<SmartSuggestOption<CachedPersonEntry>[]>(
    () => personOptions.filter((opt) => !opt.data || opt.data.gender === 'F'),
    [personOptions]
  );

  const recognizedClassification = useMemo(() => {
    const base = classifyFromRegistrationLink(originLink);
    return inferLineageFromAncestry({
      motherFamilyName,
      motherVillage,
      fatherFamilyName,
      fatherVillage,
      grandparentOrAncestorInNkangaTanga: originLink === 'father_son_nkanga',
      isSpouse: originLink === 'spouse_nkanga',
      fallback: base.lineageType,
    });
  }, [
    originLink,
    motherFamilyName,
    motherVillage,
    fatherFamilyName,
    fatherVillage,
  ]);

  const persistPendingProfileDraft = (userEmail: string) => {
    const cleanUser = normalizeUsernameInput(username);
    const cleanPhone = sanitizePhoneDigits(phone);
    const payload: PendingRegistrationPayload = {
      ...(isValidUsername(cleanUser) ? { username: cleanUser } : {}),
      displayName: fullName.trim() || 'Familiar Ne Nkanga',
      familyName: familyName.trim() || 'Ne Nkanga',
      ...(fatherFamilyName.trim() ? { fatherFamilyName: fatherFamilyName.trim() } : {}),
      ...(motherFamilyName.trim() ? { motherFamilyName: motherFamilyName.trim() } : {}),
      village: village.trim() || 'Tanga',
      ...(fatherName.trim() ? { fatherName: fatherName.trim() } : {}),
      ...(motherName.trim() ? { motherName: motherName.trim() } : {}),
      ...(fatherVillage.trim() ? { fatherVillage: fatherVillage.trim() } : {}),
      ...(motherVillage.trim() ? { motherVillage: motherVillage.trim() } : {}),
      ...(fatherCountry.trim() ? { fatherCountry: fatherCountry.trim() } : {}),
      ...(fatherProvince.trim() ? { fatherProvince: fatherProvince.trim() } : {}),
      ...(fatherMunicipality.trim() ? { fatherMunicipality: fatherMunicipality.trim() } : {}),
      ...(motherCountry.trim() ? { motherCountry: motherCountry.trim() } : {}),
      ...(motherProvince.trim() ? { motherProvince: motherProvince.trim() } : {}),
      ...(motherMunicipality.trim() ? { motherMunicipality: motherMunicipality.trim() } : {}),
      originLink,
      profileCategory: recognizedClassification.profileCategory,
      lineageType: recognizedClassification.lineageType,
      birthDate: birthDate.trim(),
      gender,
      documentType,
      documentNumber: documentNumber.trim(),
      phone: cleanPhone,
      residesInAngola,
      country: residesInAngola ? 'Angola' : country.trim() || 'Diáspora',
      provinceOrCity: provinceOrCity.trim(),
      ...(municipality.trim() ? { municipality: municipality.trim() } : {}),
      address: address.trim(),
      email: userEmail.trim().toLowerCase(),
    };
    try {
      localStorage.setItem(PENDING_REG_STORAGE_KEY, JSON.stringify(payload));
      if (photoPreview) {
        sessionStorage.setItem(PENDING_PHOTO_STORAGE_KEY, photoPreview);
      }
      if (fatherPhotoPreview) {
        sessionStorage.setItem(PENDING_FATHER_PHOTO_KEY, fatherPhotoPreview);
      }
      if (motherPhotoPreview) {
        sessionStorage.setItem(PENDING_MOTHER_PHOTO_KEY, motherPhotoPreview);
      }
    } catch {
      // Ignore storage quota restrictions
    }
  };

  const handlePhotoSelect = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'self' | 'father' | 'mother' = 'self'
  ) => {
    setErrorMsg(null);
    const rawFile = e.target.files?.[0];
    if (!rawFile) return;
    if (rawFile.size > MAX_IMAGE_UPLOAD_BYTES) {
      e.target.value = '';
      setErrorMsg('A fotografia excede o limite máximo de 15 MB.');
      return;
    }
    try {
      const buffered = await cloneFileToMemory(rawFile);
      e.target.value = '';
      const compact = await fileToCompactDataUrl(buffered);
      if (target === 'father') {
        setFatherPhotoPreview(compact);
      } else if (target === 'mother') {
        setMotherPhotoPreview(compact);
      } else {
        setPhotoPreview(compact);
        setPhotoFileName(buffered.name);
      }
    } catch {
      e.target.value = '';
      setErrorMsg('Não foi possível ler a fotografia selecionada.');
    }
  };

  const handleGoogleLogin = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setUnauthorizedHost(null);
    if (mode === 'register' && fullName.trim().length >= 2) {
      persistPendingProfileDraft(email || 'google-auth');
    }
    setLoading(true);
    try {
      // Call signInWithPopup immediately inside the click handler so browsers do not block the popup
      await signInWithPopup(auth, googleProvider);
      if (!rememberMe) {
        await setPersistence(auth, browserSessionPersistence).catch(() => undefined);
      }
    } catch (err: unknown) {
      setErrorMsg(mapAuthErrorMessage(err, 'google'));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleRedirectLogin = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setUnauthorizedHost(null);
    if (mode === 'register' && fullName.trim().length >= 2) {
      persistPendingProfileDraft(email || 'google-auth');
    }
    setLoading(true);
    try {
      await signInWithRedirect(auth, googleProvider);
    } catch (err: unknown) {
      setErrorMsg(mapAuthErrorMessage(err, 'google'));
      setLoading(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setUnauthorizedHost(null);

    if (mode === 'login') {
      if (!loginIdentifier.trim() || !password) {
        setErrorMsg('Preencha o nome de utilizador (ou e-mail) e a palavra-passe.');
        return;
      }

      setLoading(true);
      const tryOfflineLogin = (): boolean => {
        // Handled asynchronously via helper below
        return false;
      };
      void tryOfflineLogin;

      try {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          const verified = await verifyOfflineAuthCredential(loginIdentifier, password);
          if (!verified) {
            setErrorMsg(
              'Sem internet: as credenciais não correspondem a nenhuma conta já validada neste dispositivo. Verifique ou entre uma vez com internet.'
            );
            return;
          }
          const cachedAccount = readCachedUserAccountByEmail(verified.email);
          if (!cachedAccount) {
            setErrorMsg(
              'Sem internet e o perfil local desta conta não foi encontrado neste dispositivo. Ligue-se à internet para carregar pela primeira vez.'
            );
            return;
          }
          if (cachedAccount.status === 'suspended' || cachedAccount.status === 'rejected') {
            setErrorMsg('Esta conta encontra-se suspensa ou recusada.');
            return;
          }
          if (cachedAccount.status === 'pending') {
            setErrorMsg('A sua conta ainda aguarda aprovação do Administrador ou Mais Velho.');
            return;
          }
          saveOfflineSession(cachedAccount);
          onOfflineLoginSuccess?.(cachedAccount);
          return;
        }

        await setPersistence(
          auth,
          rememberMe ? browserLocalPersistence : browserSessionPersistence
        );
        const { email: resolvedEmail } = await resolveEmailForLogin(loginIdentifier);
        const cred = await signInWithEmailAndPassword(auth, resolvedEmail, password);
        await saveOfflineAuthCredential(
          resolvedEmail,
          password,
          loginIdentifier.trim().startsWith('@')
            ? normalizeUsernameInput(loginIdentifier)
            : undefined,
          cred.user.uid
        );
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code || '';
        const msg = err instanceof Error ? err.message : '';
        const isNetworkFailure =
          !navigator.onLine ||
          code === 'auth/network-request-failed' ||
          /offline|network|unavailable/i.test(msg);

        if (isNetworkFailure) {
          const verified = await verifyOfflineAuthCredential(loginIdentifier, password);
          if (verified) {
            const cachedAccount = readCachedUserAccountByEmail(verified.email);
            if (cachedAccount && cachedAccount.status === 'active') {
              saveOfflineSession(cachedAccount);
              onOfflineLoginSuccess?.(cachedAccount);
              return;
            }
            if (cachedAccount) {
              setErrorMsg(
                cachedAccount.status === 'pending'
                  ? 'A sua conta ainda aguarda aprovação do Administrador ou Mais Velho.'
                  : 'Esta conta encontra-se suspensa ou inativa.'
              );
              return;
            }
          }
          setErrorMsg(
            'Sem ligação à internet e não há sessão offline guardada para estas credenciais neste dispositivo.'
          );
          return;
        }
        setErrorMsg(mapAuthErrorMessage(err, 'email_login'));
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!email.trim() || !password) {
      setErrorMsg('Preencha o e-mail e a palavra-passe.');
      return;
    }
    if (fullName.trim().length < 3) {
      setErrorMsg('Indique o seu nome completo (mínimo 3 caracteres).');
      return;
    }
    const cleanUser = normalizeUsernameInput(username || suggestUsernameFromName(fullName));
    if (!isValidUsername(cleanUser)) {
      setErrorMsg(
        'Indique um nome de utilizador válido (3 a 40 caracteres, letras minúsculas, números, ".", "_" ou "-").'
      );
      return;
    }
    if (!familyName.trim()) {
      setErrorMsg('Indique o nome da sua família.');
      return;
    }
    const cleanDigitsPhone = sanitizePhoneDigits(phone);
    if (cleanDigitsPhone.length < 6 || !provinceOrCity.trim()) {
      setErrorMsg('Preencha um número de telefone válido (apenas números, até 15 dígitos) e a residência atual.');
      return;
    }

    setLoading(true);
    try {
      const available = await isUsernameAvailable(cleanUser);
      if (!available) {
        setErrorMsg(
          `O nome de utilizador "@${cleanUser}" já existe na plataforma. Escolha outro.`
        );
        setLoading(false);
        return;
      }

      await setPersistence(
        auth,
        rememberMe ? browserLocalPersistence : browserSessionPersistence
      );
      persistPendingProfileDraft(email.trim());
      const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
      await saveOfflineAuthCredential(email.trim(), password, cleanUser, cred.user.uid);
      await updateProfile(cred.user, {
        displayName: fullName.trim(),
      });
      await sendEmailVerification(cred.user);
      setInfoMsg(
        'Conta criada! Enviámos um link de verificação para o seu e-mail antes da aprovação pela administração.'
      );
    } catch (err: unknown) {
      setErrorMsg(mapAuthErrorMessage(err, 'email_register'));
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    const targetInput = mode === 'login' ? loginIdentifier : email;
    if (!targetInput.trim()) {
      setErrorMsg(
        'Escreva o seu nome de utilizador ou e-mail no campo acima para receber o link de recuperação.'
      );
      return;
    }
    try {
      const { email: resolvedEmail } = await resolveEmailForLogin(targetInput);
      await sendPasswordResetEmail(auth, resolvedEmail);
      setInfoMsg(`Enviámos instruções de redefinição de palavra-passe para ${resolvedEmail}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar o e-mail de recuperação. Utilize o acesso com Google.'
      );
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#DCEEFF] via-[#F2F6FC] to-white flex items-center justify-center p-4 md:p-8">
      <div className="w-full max-w-6xl bg-white rounded-2xl border border-[#DCE6F5] shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        {/* Left Heritage Showcase */}
        <div className="lg:col-span-4 relative flex flex-col justify-between p-8 bg-gradient-to-b from-[#DCEEFF] via-white to-[#FFF8E6] overflow-hidden">
          <FamilyImage
            src={defaultTangaVistaImg}
            fallbackSrc={defaultTangaVistaImg}
            alt="Paisagem da Aldeia Tanga na província do Zaire, Angola"
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover opacity-20 pointer-events-none"
          />
          <div className="absolute inset-x-0 bottom-0 h-3 bg-gradient-to-r from-[#0A2E6E] via-[#F4B400] to-[#155EEF]" />

          {onBackToHome && (
            <button
              type="button"
              onClick={onBackToHome}
              className="relative z-10 inline-flex items-center gap-1.5 text-xs font-bold text-[#0A2E6E] hover:text-[#155EEF] w-fit"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Voltar à Página Principal</span>
            </button>
          )}

          <div className="relative z-10 flex flex-col items-center text-center my-auto py-6">
            <div className="w-36 h-36 rounded-full bg-white border-2 border-[#F4B400] shadow-sm p-1.5 mb-5 flex items-center justify-center overflow-hidden">
              <FamilyImage
                src={logoImageUrl || defaultEmblemImg}
                fallbackSrc={defaultEmblemImg}
                alt="Emblema oficial da Família Ne Nkanga — Aldeia Tanga"
                className="w-full h-full object-contain rounded-full"
              />
            </div>

            <h1 className="text-2xl font-extrabold text-[#0A2E6E] tracking-tight text-balance">
              Família Ne Nkanga
            </h1>
            <p className="text-sm font-semibold text-slate-700 mt-1">
              Aldeia Tanga · Zaire · Angola
            </p>

            <div className="w-16 h-0.5 bg-[#F4B400] my-5" />

            <p className="text-sm italic text-slate-700 max-w-xs leading-relaxed">
              {mode === 'login'
                ? '“Juntos, construímos um futuro melhor.”'
                : '“Unidos pela família, pela nossa terra e pelas nossas gerações.”'}
            </p>
          </div>

          <div className="relative z-10 pt-4 text-center text-xs text-slate-600 space-y-1">
            <p className="font-semibold text-[#0A2E6E]">Proteção & Linhagem Familiar</p>
            <p>1º Registo = Administrador · Seguintes aprovados pelos Mais Velhos</p>
          </div>
        </div>

        {/* Right Authentication / Rich Registration Form */}
        <div className="lg:col-span-8 p-6 sm:p-8 md:p-10 flex flex-col justify-center bg-white">
          {pendingVerificationEmail ? (
            <div className="max-w-md mx-auto w-full space-y-5">
              <div className="flex items-center gap-3 text-[#155EEF]">
                <Mail className="w-6 h-6 shrink-0" />
                <h2 className="text-xl font-bold text-[#0A2E6E]">
                  Verifique o seu E-mail
                </h2>
              </div>
              <p className="text-sm text-slate-600 leading-relaxed">
                Enviámos um link de confirmação para <strong>{pendingVerificationEmail}</strong>.
                Confirme o seu e-mail para concluir o envio do seu perfil para aprovação.
              </p>

              {pendingFeedback && (
                <div
                  className={`p-3 rounded-lg border text-xs font-medium ${
                    pendingFeedback.type === 'error'
                      ? 'bg-red-50 border-red-200 text-red-800'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  }`}
                >
                  {pendingFeedback.text}
                </div>
              )}

              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  disabled={verifyingPending}
                  onClick={async () => {
                    if (!onResendVerification) return;
                    setVerifyingPending(true);
                    setPendingFeedback(null);
                    try {
                      await onResendVerification();
                      setPendingFeedback({
                        type: 'info',
                        text: 'Novo e-mail de confirmação enviado. Verifique a sua caixa de entrada e a pasta Spam.',
                      });
                    } catch (err) {
                      setPendingFeedback({
                        type: 'error',
                        text: mapAuthErrorMessage(err, 'email_login'),
                      });
                    } finally {
                      setVerifyingPending(false);
                    }
                  }}
                  className="px-4 py-2.5 rounded-lg bg-[#155EEF] text-white text-sm font-semibold hover:bg-[#0A2E6E] disabled:opacity-60 transition-colors whitespace-nowrap"
                >
                  Reenviar E-mail
                </button>
                <button
                  type="button"
                  disabled={verifyingPending}
                  onClick={async () => {
                    if (!onCheckVerified) {
                      window.location.reload();
                      return;
                    }
                    setVerifyingPending(true);
                    setPendingFeedback(null);
                    try {
                      const ok = await onCheckVerified();
                      if (!ok) {
                        setPendingFeedback({
                          type: 'error',
                          text: 'O e-mail ainda não aparece confirmado. Abra a ligação no seu e-mail e clique novamente.',
                        });
                      }
                    } catch {
                      setPendingFeedback({
                        type: 'error',
                        text: 'Não foi possível validar agora. Verifique a ligação à internet e tente novamente.',
                      });
                    } finally {
                      setVerifyingPending(false);
                    }
                  }}
                  className="px-4 py-2.5 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap"
                >
                  {verifyingPending ? 'A verificar...' : 'Já confirmei'}
                </button>
                <button
                  type="button"
                  onClick={onSignOutPending}
                  className="px-4 py-2.5 rounded-lg text-sm font-medium text-slate-500 hover:text-slate-800 whitespace-nowrap"
                >
                  Trocar conta
                </button>
              </div>
            </div>
          ) : (
            <div className="max-w-2xl mx-auto w-full">
              <div className="flex items-center p-1 bg-[#F2F6FC] rounded-lg mb-6 border border-[#DCE6F5]">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setErrorMsg(null);
                    setInfoMsg(null);
                    setUnauthorizedHost(null);
                  }}
                  className={`flex-1 py-2 px-4 text-sm font-semibold rounded-md transition-colors whitespace-nowrap ${
                    mode === 'login'
                      ? 'bg-white text-[#0A2E6E] shadow-sm'
                      : 'text-slate-600 hover:text-[#0A2E6E]'
                  }`}
                >
                  Entrar na Plataforma
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    setErrorMsg(null);
                    setInfoMsg(null);
                    setUnauthorizedHost(null);
                  }}
                  className={`flex-1 py-2 px-4 text-sm font-semibold rounded-md transition-colors whitespace-nowrap ${
                    mode === 'register'
                      ? 'bg-white text-[#0A2E6E] shadow-sm'
                      : 'text-slate-600 hover:text-[#0A2E6E]'
                  }`}
                >
                  Cadastro Completo
                </button>
              </div>

              <div className="mb-5">
                <h2 className="text-2xl font-bold text-[#0A2E6E]">
                  {mode === 'login' ? 'Entrar na Plataforma' : 'Registo de Membro, Amigo ou Convidado'}
                </h2>
                <p className="text-sm text-slate-500 mt-1">
                  {mode === 'login'
                    ? 'Aceda à sua conta familiar com o seu e-mail/utilizador e senha (funciona também offline após o 1.º acesso) ou através da sua conta Google.'
                    : 'Preencha a sua identificação pessoal, nome da família, aldeias dos pais, contactos, residência e fotografia. O sistema reconhece automaticamente o seu perfil.'}
                </p>
                {isOfflineNet && mode === 'login' && (
                  <div className="mt-3 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                    <strong>Modo sem internet detetado:</strong> se já entrou nesta plataforma neste dispositivo, introduza o seu utilizador ou e-mail e a sua senha normalmente para aceder aos dados guardados e registar alterações para sincronização futura.
                  </div>
                )}
              </div>

              {errorMsg && (
                <div className="mb-4 p-3.5 rounded-lg bg-red-50 border border-red-200 space-y-2.5 text-sm text-red-800">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
                    <span>{errorMsg}</span>
                  </div>
                  {unauthorizedHost && (
                    <div className="ml-6 p-2.5 rounded-lg bg-white border border-red-200 space-y-2 text-xs text-slate-700">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          Domínio a autorizar:{' '}
                          <code className="px-1.5 py-0.5 rounded bg-slate-100 font-mono font-bold text-[#0A2E6E]">
                            {unauthorizedHost}
                          </code>
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(unauthorizedHost).then(() => {
                              setCopiedHost(true);
                              setTimeout(() => setCopiedHost(false), 2200);
                            });
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0A2E6E] text-white font-bold hover:bg-[#155EEF]"
                        >
                          {copiedHost ? (
                            <Check className="w-3.5 h-3.5 text-[#F4B400]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          <span>{copiedHost ? 'Copiado!' : 'Copiar domínio'}</span>
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-600">
                        No Firebase Console (projeto <strong>{firebaseConfig.projectId}</strong>):{' '}
                        <strong>Authentication → Settings → Authorized domains → Add domain</strong>.
                        Enquanto isso, pode entrar com o seu nome de utilizador/e-mail e senha acima.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {infoMsg && (
                <div className="mb-4 p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 flex items-start gap-2.5 text-sm text-emerald-800">
                  <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-600" />
                  <span>{infoMsg}</span>
                </div>
              )}

              <form onSubmit={handleEmailSubmit} className="space-y-4">
                {mode === 'register' && (
                  <div className="space-y-4">
                    {/* Profile Photo Upload & Preview */}
                    <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-4 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
                      <div className="w-16 h-16 rounded-full bg-white border-2 border-[#F4B400] overflow-hidden flex items-center justify-center shrink-0">
                        {photoPreview ? (
                          <img
                            src={photoPreview}
                            alt="Fotografia de perfil"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <User className="w-7 h-7 text-slate-400" />
                        )}
                      </div>
                      <div className="flex-1 space-y-1">
                        <p className="text-xs font-bold text-[#0A2E6E]">
                          Fotografia do Perfil (Obrigatória ou após aprovação, máx. 15 MB)
                        </p>
                        <p className="text-xs text-slate-500">
                          {photoFileName ? `Selecionada: ${photoFileName}` : 'Ajuda os Mais Velhos e familiares a reconhecê-lo(a).'}
                        </p>
                      </div>
                      <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-[#155EEF]/40 text-xs font-bold text-[#0A2E6E] cursor-pointer hover:bg-blue-50 whitespace-nowrap shrink-0">
                        <Camera className="w-4 h-4 text-[#155EEF]" />
                        <span>Escolher Foto</span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp,image/gif"
                          onChange={(e) => void handlePhotoSelect(e)}
                          className="hidden"
                        />
                      </label>
                    </div>

                    {/* Automatic Lineage & Profile Recognition */}
                    <div className="p-4 rounded-xl border border-[#DCE6F5] bg-slate-50/70 space-y-3">
                      <label className="block text-xs font-bold text-[#0A2E6E]">
                        Vínculo com a Família Ne Nkanga – Aldeia Tanga *
                      </label>
                      <select
                        value={originLink}
                        onChange={(e) => setOriginLink(e.target.value as OriginLinkInput)}
                        className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-white font-medium"
                      >
                        {ORIGIN_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.title}
                          </option>
                        ))}
                      </select>

                      <div className="p-3 rounded-lg bg-white border border-[#155EEF]/25 flex items-start gap-2.5">
                        <ShieldCheck className="w-4 h-4 text-[#155EEF] mt-0.5 shrink-0" />
                        <div className="text-xs">
                          <p className="font-bold text-[#0A2E6E]">
                            Perfil Reconhecido Automaticamente: {recognizedClassification.label}
                          </p>
                          <p className="text-slate-600 mt-0.5">
                            {recognizedClassification.description}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Personal & African Family Identification */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Nome Completo *
                        </label>
                        <SmartSuggestInput<CachedPersonEntry>
                          icon={<Users className="w-4 h-4" />}
                          value={fullName}
                          options={personOptions}
                          onChange={(nextName) => {
                            setFullName(nextName);
                            if (!usernameTouched) {
                              setUsername(
                                nextName.trim().length >= 3
                                  ? suggestUsernameFromName(nextName)
                                  : ''
                              );
                            }
                          }}
                          onSelectOption={(opt) => {
                            if (opt.data) {
                              if (opt.data.familyName) setFamilyName(opt.data.familyName);
                              if (opt.data.originVillage) setVillage(opt.data.originVillage);
                              if (opt.data.fatherName && !fatherName) setFatherName(opt.data.fatherName);
                              if (opt.data.motherName && !motherName) setMotherName(opt.data.motherName);
                              setGender(opt.data.gender);
                            }
                          }}
                          placeholder="Ex: Ngonga Manuel"
                          maxLength={120}
                          className="w-full py-2 text-sm border border-slate-300 rounded-lg bg-white"
                          required
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Nome de Utilizador (Login) *
                        </label>
                        <div className="relative">
                          <span className="text-slate-400 text-xs font-bold absolute left-3 top-1/2 -translate-y-1/2">
                            @
                          </span>
                          <input
                            type="text"
                            placeholder="ex: ngonga.manuel"
                            value={username}
                            onChange={(e) => {
                              setUsernameTouched(true);
                              setUsername(normalizeUsernameInput(e.target.value));
                            }}
                            maxLength={40}
                            className="w-full pl-7 pr-3 py-2 text-sm border border-slate-300 rounded-lg lowercase"
                            required
                          />
                        </div>
                        <p className="text-[10px] text-slate-500 mt-0.5">
                          Letras minúsculas, números, ponto ou traço (usado para entrar).
                        </p>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Nome da Sua Família *
                        </label>
                        <SmartSuggestInput
                          value={familyName}
                          onChange={setFamilyName}
                          options={familyNameOptions}
                          placeholder="Ex: Ne Nkanga"
                          maxLength={80}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                          required
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Aldeia de Origem *
                        </label>
                        <SmartSuggestInput
                          icon={<Home className="w-4 h-4" />}
                          value={village}
                          onChange={setVillage}
                          options={villageOptions}
                          placeholder="Ex: Tanga"
                          maxLength={80}
                          className="w-full py-2 text-sm border border-slate-300 rounded-lg bg-white"
                          required
                        />
                      </div>

                      <div className="sm:col-span-2 p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[#0A2E6E]">
                            Dados & Origem do Pai
                          </span>
                          <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-[11px] font-semibold text-[#0A2E6E] cursor-pointer hover:border-[#155EEF]">
                            <Camera className="w-3.5 h-3.5 text-[#155EEF]" />
                            <span>{fatherPhotoPreview ? 'Alterar Foto do Pai' : 'Foto do Pai'}</span>
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp,image/gif"
                              onChange={(e) => void handlePhotoSelect(e, 'father')}
                              className="hidden"
                            />
                          </label>
                        </div>
                        <div className="flex items-center gap-3">
                          {fatherPhotoPreview && (
                            <img
                              src={fatherPhotoPreview}
                              alt="Pai"
                              className="w-11 h-11 rounded-full object-cover border border-[#155EEF] shrink-0"
                            />
                          )}
                          <div className="flex-1 grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <SmartSuggestInput<CachedPersonEntry>
                              value={fatherName}
                              onChange={setFatherName}
                              options={fatherPersonOptions}
                              onSelectOption={(opt) => {
                                if (opt.data) {
                                  if (opt.data.familyName) setFatherFamilyName(opt.data.familyName);
                                  if (opt.data.originVillage) setFatherVillage(opt.data.originVillage);
                                  if (opt.data.country) setFatherCountry(opt.data.country);
                                  if (opt.data.provinceOrCity) setFatherProvince(opt.data.provinceOrCity);
                                }
                              }}
                              placeholder="Nome completo do pai"
                              maxLength={140}
                              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                            />
                            <SmartSuggestInput
                              value={fatherFamilyName}
                              onChange={setFatherFamilyName}
                              options={familyNameOptions}
                              placeholder="Família do pai"
                              maxLength={80}
                              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                            />
                            <SmartSuggestInput
                              value={fatherVillage}
                              onChange={setFatherVillage}
                              options={villageOptions}
                              placeholder="Aldeia do pai"
                              maxLength={80}
                              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                            />
                          </div>
                        </div>
                        <LocationCascadeSelect
                          compact
                          country={fatherCountry}
                          province={fatherProvince}
                          municipality={fatherMunicipality}
                          onCountryChange={setFatherCountry}
                          onProvinceChange={setFatherProvince}
                          onMunicipalityChange={setFatherMunicipality}
                          labels={{
                            country: 'País do Pai',
                            province: 'Província do Pai',
                            municipality: 'Município do Pai',
                          }}
                        />
                      </div>

                      <div className="sm:col-span-2 p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[#0A2E6E]">
                            Dados & Origem da Mãe
                          </span>
                          <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-[11px] font-semibold text-[#0A2E6E] cursor-pointer hover:border-[#155EEF]">
                            <Camera className="w-3.5 h-3.5 text-[#155EEF]" />
                            <span>{motherPhotoPreview ? 'Alterar Foto da Mãe' : 'Foto da Mãe'}</span>
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp,image/gif"
                              onChange={(e) => void handlePhotoSelect(e, 'mother')}
                              className="hidden"
                            />
                          </label>
                        </div>
                        <div className="flex items-center gap-3">
                          {motherPhotoPreview && (
                            <img
                              src={motherPhotoPreview}
                              alt="Mãe"
                              className="w-11 h-11 rounded-full object-cover border border-[#155EEF] shrink-0"
                            />
                          )}
                          <div className="flex-1 grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <SmartSuggestInput<CachedPersonEntry>
                              value={motherName}
                              onChange={setMotherName}
                              options={motherPersonOptions}
                              onSelectOption={(opt) => {
                                if (opt.data) {
                                  if (opt.data.familyName) setMotherFamilyName(opt.data.familyName);
                                  if (opt.data.originVillage) setMotherVillage(opt.data.originVillage);
                                  if (opt.data.country) setMotherCountry(opt.data.country);
                                  if (opt.data.provinceOrCity) setMotherProvince(opt.data.provinceOrCity);
                                }
                              }}
                              placeholder="Nome completo da mãe"
                              maxLength={140}
                              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                            />
                            <SmartSuggestInput
                              value={motherFamilyName}
                              onChange={setMotherFamilyName}
                              options={familyNameOptions}
                              placeholder="Família da mãe"
                              maxLength={80}
                              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                            />
                            <SmartSuggestInput
                              value={motherVillage}
                              onChange={setMotherVillage}
                              options={villageOptions}
                              placeholder="Aldeia da mãe"
                              maxLength={80}
                              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                            />
                          </div>
                        </div>
                        <LocationCascadeSelect
                          compact
                          country={motherCountry}
                          province={motherProvince}
                          municipality={motherMunicipality}
                          onCountryChange={setMotherCountry}
                          onProvinceChange={setMotherProvince}
                          onMunicipalityChange={setMotherMunicipality}
                          labels={{
                            country: 'País da Mãe',
                            province: 'Província da Mãe',
                            municipality: 'Município da Mãe',
                          }}
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Data de Nascimento
                        </label>
                        <input
                          type="date"
                          value={birthDate}
                          onChange={(e) => setBirthDate(e.target.value)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Género
                        </label>
                        <select
                          value={gender}
                          onChange={(e) => setGender(e.target.value as 'M' | 'F')}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                        >
                          <option value="M">Masculino</option>
                          <option value="F">Feminino</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Tipo de Identificação Pessoal
                        </label>
                        <select
                          value={documentType}
                          onChange={(e) => setDocumentType(e.target.value as DocumentType)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                        >
                          <option value="BI">Bilhete de Identidade (BI)</option>
                          <option value="Passaporte">Passaporte</option>
                          <option value="Cedula">Cédula Pessoal</option>
                          <option value="CartaoResidencia">Cartão de Residência</option>
                          <option value="Outro">Outro</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Nº do Documento
                        </label>
                        <input
                          type="text"
                          value={documentNumber}
                          onChange={(e) => setDocumentNumber(e.target.value)}
                          placeholder="Ex: 004519823ZA041"
                          maxLength={40}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Telefone / WhatsApp * (só números, máx. 15 dígitos)
                        </label>
                        <div className="relative">
                          <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="tel"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            value={phone}
                            onChange={(e) => setPhone(sanitizePhoneDigits(e.target.value))}
                            placeholder="244923000000"
                            maxLength={15}
                            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                            required
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Local de Residência
                        </label>
                        <select
                          value={residesInAngola ? 'angola' : 'diaspora'}
                          onChange={(e) => {
                            const inAngola = e.target.value === 'angola';
                            setResidesInAngola(inAngola);
                            setCountry(inAngola ? 'Angola' : 'Portugal');
                            setProvinceOrCity(inAngola ? 'Luanda' : 'Lisboa');
                            setMunicipality(inAngola ? 'Luanda' : 'Lisboa');
                          }}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                        >
                          <option value="angola">Angola</option>
                          <option value="diaspora">Fora de Angola (Diáspora)</option>
                        </select>
                      </div>

                      <div className="sm:col-span-2">
                        <LocationCascadeSelect
                          country={residesInAngola ? 'Angola' : country}
                          province={provinceOrCity}
                          municipality={municipality}
                          lockCountry={residesInAngola}
                          requiredCountry
                          requiredProvince
                          onCountryChange={setCountry}
                          onProvinceChange={setProvinceOrCity}
                          onMunicipalityChange={setMunicipality}
                          labels={{
                            country: 'País Atual',
                            province: 'Província / Cidade Atual',
                            municipality: 'Município / Localidade',
                          }}
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Morada / Bairro Atual
                        </label>
                        <input
                          type="text"
                          value={address}
                          onChange={(e) => setAddress(e.target.value)}
                          placeholder="Rua, bairro ou referência de residência"
                          maxLength={240}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>
                  </div>
                )}

                <div className={mode === 'register' ? 'grid grid-cols-1 sm:grid-cols-2 gap-3.5' : 'space-y-4'}>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      {mode === 'login' ? 'Nome de Utilizador ou E-mail *' : 'E-mail *'}
                    </label>
                    <div className="relative">
                      {mode === 'login' ? (
                        <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      ) : (
                        <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      )}
                      {mode === 'login' ? (
                        <input
                          type="text"
                          placeholder="ngonga.manuel ou nome@exemplo.ao"
                          value={loginIdentifier}
                          onChange={(e) => setLoginIdentifier(e.target.value)}
                          maxLength={160}
                          className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30 focus:border-[#155EEF]"
                          required
                        />
                      ) : (
                        <input
                          type="email"
                          placeholder="nome@exemplo.ao"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          maxLength={160}
                          className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30 focus:border-[#155EEF]"
                          required
                        />
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Senha *
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        placeholder="••••••••"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        maxLength={128}
                        className="w-full pl-9 pr-10 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30 focus:border-[#155EEF]"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>

                {mode === 'login' && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <label className="inline-flex items-center gap-2 text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={rememberMe}
                        onChange={(e) => setRememberMe(e.target.checked)}
                        className="rounded border-slate-300 text-[#155EEF]"
                      />
                      <span>Manter sessão iniciada neste dispositivo</span>
                    </label>
                    <button
                      type="button"
                      onClick={handleResetPassword}
                      className="text-[#155EEF] font-medium hover:underline"
                    >
                      Esqueceu a senha?
                    </button>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 rounded-lg bg-[#155EEF] text-white text-sm font-bold hover:bg-[#0A2E6E] disabled:opacity-60 transition-colors flex items-center justify-center gap-2"
                >
                  <span>
                    {loading
                      ? 'A processar...'
                      : mode === 'login'
                      ? 'Entrar'
                      : 'Enviar Cadastro para Aprovação'}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>

              <div className="relative my-5">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-slate-200" />
                </div>
                <div className="relative flex justify-center text-xs">
                  <span className="px-3 bg-white text-slate-400">ou</span>
                </div>
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={handleGoogleLogin}
                className="w-full py-2.5 px-4 rounded-lg border border-slate-300 bg-white text-slate-800 text-sm font-semibold hover:bg-slate-50 disabled:opacity-60 transition-colors flex items-center justify-center gap-2.5"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#EA4335"
                    d="M12 5.04c1.94 0 3.68.67 5.05 1.98l3.77-3.77C18.54 1.19 15.54 0 12 0 7.31 0 3.25 2.69 1.28 6.6l4.41 3.42C6.73 6.95 9.15 5.04 12 5.04z"
                  />
                  <path
                    fill="#4285F4"
                    d="M23.49 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.44c-.28 1.49-1.12 2.75-2.38 3.6l3.85 2.98c2.25-2.07 3.58-5.13 3.58-8.77z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.69 14.98A7.15 7.15 0 0 1 5.31 12c0-1.03.18-2.03.5-2.98L1.4 5.6A12.01 12.01 0 0 0 0 12c0 1.94.46 3.77 1.28 5.4l4.41-3.42z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.96-1.07 7.95-2.91l-3.85-2.98c-1.07.72-2.44 1.15-4.1 1.15-2.85 0-5.27-1.91-6.13-4.5l-4.41 3.42C3.25 21.31 7.31 24 12 24z"
                  />
                </svg>
                <span>
                  {mode === 'register'
                    ? 'Continuar Cadastro com Google'
                    : 'Entrar com Google'}
                </span>
              </button>

              {showGoogleRedirectFallback && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleGoogleRedirectLogin}
                  className="mt-2.5 w-full py-2 px-4 rounded-lg border border-[#155EEF]/40 bg-[#F2F6FC] text-[#0A2E6E] text-xs font-bold hover:bg-[#DCEEFF] disabled:opacity-60 transition-colors"
                >
                  Entrar com Google (Mesma Janela)
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
