import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AtSign,
  Award,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  FileCheck2,
  Heart,
  Image as ImageIcon,
  Lock,
  MessageCircle,
  MessageSquare,
  Paperclip,
  Pencil,
  Reply,
  Search,
  Send,
  Sparkles,
  ThumbsUp,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { normalizeText, sanitizeField } from '../lib/antiDuplication';
import { recordAuditLog } from '../lib/auditLogger';
import { parseChronologicalSlices } from '../lib/chronology';
import { auth, db } from '../lib/firebase';
import { getLineageBadgeClasses, getLineageShortLabel } from '../lib/lineage';
import { markFsMediaPublic } from '../lib/mediaResolver';
import {
  cloneFileListToMemory,
  cloneFileToMemory,
  uploadFamilyImage,
  uploadFamilyImages,
} from '../lib/mediaUpload';
import { readOfflineSnapshot, writeOfflineSnapshot } from '../lib/offlineCache';
import {
  applyOptimisticCollectionCache,
  enqueueOfflineReplay,
  fastCommit,
} from '../lib/offlineSyncQueue';
import {
  buildPrivacyViewer,
  isPostVisibleToViewer,
  resolveEventParticipantsLabel,
} from '../lib/privacyFilter';
import { AnimatedCommentTicker } from './AnimatedCommentTicker';
import { ChronologicalMarkerBar, ChronologicalTextView } from './ChronologicalTextView';
import { FamilyImage } from './FamilyImage';
import { PhotoGalleryGrid } from './PhotoGalleryGrid';
import {
  ChatMessage,
  Conversation,
  FAMILY_ID,
  FamilyMember,
  FIELD_LIMITS,
  MAX_IMAGE_UPLOAD_BYTES,
  MAX_POST_IMAGES,
  MemberDirectoryEntry,
  PendingPost,
  PostComment,
  PostReaction,
  ReactionType,
  SocialPost,
  UserAccount,
  UserRole,
} from '../types/family';

interface SocialNetworkModuleProps {
  currentUser: UserAccount;
  directory: MemberDirectoryEntry[];
  members?: FamilyMember[];
  isCoreFamilyMember?: boolean;
  pendingPosts?: PendingPost[];
  focusPostId?: string | null;
  onClearFocusPost?: () => void;
  focusChatPeerUid?: string | null;
  onClearFocusChatPeer?: () => void;
  onOpenMemberProfile?: (memberId: string) => void;
}

interface MentionCandidate {
  key: string;
  displayName: string;
  normalizedName: string;
  memberId?: string;
  uid?: string;
  subtitle: string;
  photoUrl?: string;
}

function getAtMentionQuery(
  text: string,
  cursorPos: number | null
): { query: string; startIdx: number; endIdx: number } | null {
  const pos = cursorPos ?? text.length;
  const beforeCursor = text.slice(0, pos);
  const atIdx = beforeCursor.lastIndexOf('@');
  if (atIdx === -1) return null;
  if (atIdx > 0 && !/\s/.test(beforeCursor[atIdx - 1])) return null;
  const fragment = beforeCursor.slice(atIdx + 1);
  if (fragment.includes('\n') || fragment.length > 35) return null;
  return { query: fragment, startIdx: atIdx, endIdx: pos };
}

const ROLE_DISPLAY: Record<UserRole, string> = {
  super_admin: 'Administrador',
  elder: 'Mais Velho(a)',
  treasurer: 'Tesoureiro(a)',
  secretary: 'Secretário(a)',
  member: 'Membro',
};

const REACTION_OPTIONS: { type: ReactionType; label: string; icon: string }[] = [
  { type: 'like', label: 'Gosto', icon: '👍' },
  { type: 'love', label: 'União', icon: '❤️' },
  { type: 'pride', label: 'Orgulho', icon: '🙏' },
  { type: 'celebrate', label: 'Festa', icon: '🎉' },
];

function isPeerOnline(peer: MemberDirectoryEntry): boolean {
  if (!peer.isOnline) return false;
  const ts = peer.lastSeenAt as { seconds?: number } | undefined;
  if (!ts?.seconds) return Boolean(peer.isOnline);
  const ageMs = Date.now() - ts.seconds * 1000;
  return ageMs <= 5 * 60 * 1000;
}

function getPostImages(post: SocialPost): string[] {
  if (post.imageUrls && post.imageUrls.length > 0) return post.imageUrls;
  if (post.imageUrl) return [post.imageUrl];
  return [];
}

function formatRelativeOrDate(ts: unknown): string {
  const sec = (ts as { seconds?: number } | undefined)?.seconds;
  if (!sec) return 'Agora';
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - sec);
  if (diffSec < 60) return 'Agora';
  if (diffSec < 3600) return `Há ${Math.floor(diffSec / 60)} min`;
  if (diffSec < 86400) return `Há ${Math.floor(diffSec / 3600)} h`;
  const d = new Date(sec * 1000);
  return d.toLocaleDateString('pt-PT', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatSocialError(err: unknown, fallback: string): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '').toLowerCase()
      : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  const lower = msg.toLowerCase();

  if (code === 'permission-denied' || lower.includes('permission')) {
    return 'Sem permissão para concluir esta ação. Verifique se a sua sessão e conta estão ativas.';
  }
  if (code === 'failed-precondition' || lower.includes('index')) {
    return 'Configuração de índice pendente no servidor. Tente novamente em instantes.';
  }
  if (
    code === 'unavailable' ||
    lower.includes('offline') ||
    lower.includes('network') ||
    lower.includes('failed to fetch')
  ) {
    return 'Sem ligação à internet no momento. Os seus dados em cache permanecem disponíveis.';
  }
  return fallback;
}

export const SocialNetworkModule: React.FC<SocialNetworkModuleProps> = ({
  currentUser,
  directory,
  members = [],
  isCoreFamilyMember = true,
  pendingPosts = [],
  focusPostId = null,
  onClearFocusPost,
  focusChatPeerUid = null,
  onClearFocusChatPeer,
  onOpenMemberProfile,
}) => {
  const [tab, setTab] = useState<'feed' | 'chat'>('feed');
  const [posts, setPosts] = useState<SocialPost[]>([]);
  const [feedFilter, setFeedFilter] = useState<'all' | 'photos' | 'home' | 'official'>('all');
  const [postSearchQuery, setPostSearchQuery] = useState('');
  const [expandedPostId, setExpandedPostId] = useState<string | null>(focusPostId);
  const [commentsByPost, setCommentsByPost] = useState<Record<string, PostComment[]>>({});
  const [reactionsByPost, setReactionsByPost] = useState<Record<string, PostReaction[]>>({});
  const [myReactions, setMyReactions] = useState<Record<string, PostReaction | null>>({});

  useEffect(() => {
    if (!isCoreFamilyMember && tab === 'chat') {
      setTab('feed');
    }
  }, [isCoreFamilyMember, tab]);

  useEffect(() => {
    if (focusPostId) {
      setTab('feed');
      setExpandedPostId(focusPostId);
    }
  }, [focusPostId]);

  useEffect(() => {
    if (!focusChatPeerUid || !isCoreFamilyMember) return;
    setTab('chat');
    const peer = directory.find((m) => m.uid === focusChatPeerUid);
    if (peer) {
      setSelectedPeer(peer);
    }
    onClearFocusChatPeer?.();
  }, [focusChatPeerUid, directory, onClearFocusChatPeer, isCoreFamilyMember]);

  // Compose Multi-Photo Post & @ Mentions
  const [postTitle, setPostTitle] = useState('');
  const [postReferenceDate, setPostReferenceDate] = useState(
    () => new Date().toISOString().slice(0, 10)
  );
  const [postContent, setPostContent] = useState('');
  const [postCursorPos, setPostCursorPos] = useState<number | null>(null);
  const [showPostMentionMenu, setShowPostMentionMenu] = useState(false);
  const [postLocation, setPostLocation] = useState(
    currentUser.provinceOrCity || currentUser.village || 'Aldeia Tanga'
  );
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [previewUrls, setPreviewUrls] = useState<string[]>([]);
  const [selectedPhotoCaptions, setSelectedPhotoCaptions] = useState<string[]>([]);
  const [postRelatedToSelf, setPostRelatedToSelf] = useState(false);
  const [postRelatedMemberIds, setPostRelatedMemberIds] = useState<string[]>([]);
  const [postVisibility, setPostVisibility] = useState<'family' | 'private_mentions'>('family');
  const [postTagSearch, setPostTagSearch] = useState('');
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [postFeedback, setPostFeedback] = useState<string | null>(null);

  // Inline Edit Post
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [editPostTitle, setEditPostTitle] = useState('');
  const [editPostReferenceDate, setEditPostReferenceDate] = useState('');
  const [editPostContent, setEditPostContent] = useState('');
  const [editPostRelatedToSelf, setEditPostRelatedToSelf] = useState(false);
  const [editPostRelatedMemberIds, setEditPostRelatedMemberIds] = useState<string[]>([]);
  const [editPostVisibility, setEditPostVisibility] = useState<'family' | 'private_mentions'>('family');
  const [editTagSearch, setEditTagSearch] = useState('');
  const [savingPostEdit, setSavingPostEdit] = useState(false);
  const [processingPendingId, setProcessingPendingId] = useState<string | null>(null);

  // Comment Input & @ Mentions
  const [commentInputs, setCommentInputs] = useState<Record<string, string>>({});
  const [activeCommentPostId, setActiveCommentPostId] = useState<string | null>(null);
  const [commentCursorPos, setCommentCursorPos] = useState<number | null>(null);
  const commentInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // Lightbox
  const [lightboxImages, setLightboxImages] = useState<string[] | null>(null);
  const [lightboxIdx, setLightboxIdx] = useState(0);

  // 1-on-1 Chat State
  const [memberSearch, setMemberSearch] = useState('');
  const [presenceFilter, setPresenceFilter] = useState<'all' | 'online'>('all');
  const [selectedPeer, setSelectedPeer] = useState<MemberDirectoryEntry | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatText, setChatText] = useState('');
  const [chatFile, setChatFile] = useState<File | null>(null);
  const [chatFilePreview, setChatFilePreview] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [sendingChat, setSendingChat] = useState(false);

  const canModerate = currentUser.role === 'super_admin' || currentUser.role === 'elder';
  const safeCurrentAuthorName = (() => {
    const clean = sanitizeField(currentUser.displayName || '', 120);
    return clean.length >= 2 ? clean : 'Membro Familiar';
  })();

  const authorDirectoryByUid = useMemo(() => {
    const map = new Map<string, { photoUrl?: string; username?: string }>();
    for (const d of directory) {
      map.set(d.uid, {
        ...(d.photoUrl ? { photoUrl: d.photoUrl } : {}),
        ...(d.username ? { username: d.username } : {}),
      });
    }
    map.set(currentUser.uid, {
      ...(currentUser.photoUrl ? { photoUrl: currentUser.photoUrl } : {}),
      ...(currentUser.username ? { username: currentUser.username } : {}),
    });
    return map;
  }, [directory, currentUser.uid, currentUser.photoUrl, currentUser.username]);

  // Unified @mention catalog merging family members + active platform accounts
  const mentionCatalog = useMemo<MentionCandidate[]>(() => {
    const byNorm = new Map<string, MentionCandidate>();

    for (const m of members) {
      const norm = normalizeText(m.fullName);
      if (!norm) continue;
      byNorm.set(norm, {
        key: `mem_${m.id}`,
        displayName: m.fullName,
        normalizedName: norm,
        memberId: m.id,
        ...(m.linkedUid ? { uid: m.linkedUid } : {}),
        subtitle: `${m.memberCode} · Aldeia ${m.originVillage}`,
        ...(m.photoUrl ? { photoUrl: m.photoUrl } : {}),
      });
    }

    for (const d of directory) {
      const norm = normalizeText(d.displayName);
      if (!norm) continue;
      const existing = byNorm.get(norm);
      if (existing) {
        if (!existing.uid) existing.uid = d.uid;
        if (!existing.photoUrl && d.photoUrl) existing.photoUrl = d.photoUrl;
      } else {
        byNorm.set(norm, {
          key: `usr_${d.uid}`,
          displayName: d.displayName,
          normalizedName: norm,
          uid: d.uid,
          subtitle: `${ROLE_DISPLAY[d.role] || 'Membro'} · ${d.provinceOrCity || d.village || ''}`,
          ...(d.photoUrl ? { photoUrl: d.photoUrl } : {}),
        });
      }
    }

    return Array.from(byNorm.values()).sort((a, b) =>
      (a.displayName || '').localeCompare(b.displayName || '')
    );
  }, [members, directory]);

  const extractMentionsFromText = (text: string) => {
    const normContent = normalizeText(text);
    const mentionedNames: string[] = [];
    const mentionedMemberIds: string[] = [];
    const mentionedUids: string[] = [];
    const seenNames = new Set<string>();

    for (const cand of mentionCatalog) {
      if (normContent.includes(`@${cand.normalizedName}`)) {
        if (!seenNames.has(cand.displayName) && mentionedNames.length < 20) {
          seenNames.add(cand.displayName);
          mentionedNames.push(cand.displayName.slice(0, 140));
        }
        if (
          cand.memberId &&
          !mentionedMemberIds.includes(cand.memberId) &&
          mentionedMemberIds.length < 20
        ) {
          mentionedMemberIds.push(cand.memberId);
        }
        if (cand.uid && !mentionedUids.includes(cand.uid) && mentionedUids.length < 20) {
          mentionedUids.push(cand.uid);
        }
      }
    }

    return { mentionedNames, mentionedMemberIds, mentionedUids };
  };

  const renderTextWithMentions = (text: string) => {
    const safeText = text || '';
    const names = mentionCatalog
      .map((c) => c.displayName)
      .filter((n) => n && n.length >= 2)
      .sort((a, b) => b.length - a.length);

    if (names.length === 0 || !safeText.includes('@')) {
      return safeText;
    }

    const escaped = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const regex = new RegExp(`(@(?:${escaped.join('|')}))`, 'gi');
    const parts = safeText.split(regex);

    return parts.map((part, idx) => {
      if (part.startsWith('@') && part.length > 1) {
        const cand = mentionCatalog.find(
          (c) => normalizeText(c.displayName) === normalizeText(part.slice(1))
        );
        if (cand) {
          if (cand.memberId && onOpenMemberProfile) {
            return (
              <button
                key={`${part}_${idx}`}
                type="button"
                onClick={(ev) => {
                  ev.stopPropagation();
                  onOpenMemberProfile(cand.memberId!);
                }}
                title={`Abrir ficha familiar de ${cand.displayName}`}
                className="inline-block px-1.5 py-0.5 rounded bg-[#DCEEFF] text-[#0A2E6E] font-bold hover:bg-[#155EEF] hover:text-white transition-colors"
              >
                {part}
              </button>
            );
          }
          return (
            <span
              key={`${part}_${idx}`}
              className="inline-block px-1 py-0.5 rounded bg-[#DCEEFF] text-[#0A2E6E] font-bold"
            >
              {part}
            </span>
          );
        }
      }
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    });
  };

  const postMentionTrigger = useMemo(() => {
    if (!showPostMentionMenu) return null;
    const trigger = getAtMentionQuery(postContent, postCursorPos);
    if (!trigger) return null;
    const q = normalizeText(trigger.query);
    const matches = mentionCatalog
      .filter((c) => !q || c.normalizedName.includes(q))
      .slice(0, 6);
    if (matches.length === 0) return null;
    return { ...trigger, matches };
  }, [showPostMentionMenu, postContent, postCursorPos, mentionCatalog]);

  const activeCommentMentionTrigger = useMemo(() => {
    if (!activeCommentPostId) return null;
    const text = commentInputs[activeCommentPostId] || '';
    const trigger = getAtMentionQuery(text, commentCursorPos);
    if (!trigger) return null;
    const q = normalizeText(trigger.query);
    const matches = mentionCatalog
      .filter((c) => !q || c.normalizedName.includes(q))
      .slice(0, 6);
    if (matches.length === 0) return null;
    return { postId: activeCommentPostId, ...trigger, matches };
  }, [activeCommentPostId, commentInputs, commentCursorPos, mentionCatalog]);

  // Subscribe to Social Posts (offline snapshot + live updates up to 250 posts)
  useEffect(() => {
    const cached = readOfflineSnapshot<SocialPost[]>('posts');
    if (cached && cached.length > 0) {
      setPosts(cached);
    }

    const onCacheUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ key?: string }>).detail;
      if (detail?.key === 'posts') {
        const nextCached = readOfflineSnapshot<SocialPost[]>('posts');
        if (nextCached) setPosts(nextCached);
      }
    };
    window.addEventListener('nkanga-offline-cache-updated', onCacheUpdated);

    const q = query(
      collection(db, 'posts'),
      where('familyId', '==', FAMILY_ID),
      limit(250)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SocialPost, 'id'>),
        }));
        if (
          snap.metadata.fromCache &&
          list.length === 0 &&
          (readOfflineSnapshot<SocialPost[]>('posts')?.length ?? 0) > 0
        ) {
          return;
        }
        const nowSec = Math.floor(Date.now() / 1000);
        list.sort((a, b) => {
          const ta = (a.createdAt as { seconds?: number } | null | undefined)?.seconds ?? nowSec;
          const tb = (b.createdAt as { seconds?: number } | null | undefined)?.seconds ?? nowSec;
          return tb - ta;
        });
        writeOfflineSnapshot('posts', list);
        setPosts(list);
      },
      (err) => {
        console.warn('posts snapshot warning:', err.message);
        if (typeof navigator !== 'undefined' && navigator.onLine) {
          setPostError((prev) => prev || formatSocialError(err, 'Não foi possível atualizar o mural neste momento.'));
        }
      }
    );
    return () => {
      window.removeEventListener('nkanga-offline-cache-updated', onCacheUpdated);
      unsub();
    };
  }, []);

  // Load user's reactions for visible posts (avoid re-reading unchanged posts)
  const loadedReactionKeysRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (posts.length === 0) return;
    if ((typeof navigator !== 'undefined' && !navigator.onLine) || !auth.currentUser) return;
    const toLoad = posts
      .slice(0, 25)
      .filter((p) => !loadedReactionKeysRef.current.has(`${currentUser.uid}:${p.id}`));
    if (toLoad.length === 0) return;

    let cancelled = false;
    async function loadMyReactions() {
      const next: Record<string, PostReaction | null> = {};
      await Promise.all(
        toLoad.map(async (p) => {
          const key = `${currentUser.uid}:${p.id}`;
          loadedReactionKeysRef.current.add(key);
          try {
            const snap = await getDoc(doc(db, 'posts', p.id, 'reactions', currentUser.uid));
            next[p.id] = snap.exists() ? (snap.data() as PostReaction) : null;
          } catch {
            loadedReactionKeysRef.current.delete(key);
          }
        })
      );
      if (!cancelled && Object.keys(next).length > 0) {
        setMyReactions((prev) => ({ ...prev, ...next }));
      }
    }
    void loadMyReactions();
    return () => {
      cancelled = true;
    };
  }, [posts, currentUser.uid]);

  // Preload comments for posts with comments so multi-comment posts rotate smoothly in feed
  const loadedPostCommentCountsRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    const candidates = posts
      .slice(0, 20)
      .filter((p) => {
        const count = p.commentsCount || 0;
        if (count <= 0) return false;
        return loadedPostCommentCountsRef.current.get(p.id) !== count;
      });
    if (candidates.length === 0) return;

    let cancelled = false;
    void Promise.all(
      candidates.map(async (p) => {
        loadedPostCommentCountsRef.current.set(p.id, p.commentsCount || 0);
        try {
          const snap = await getDocs(
            query(
              collection(db, 'posts', p.id, 'comments'),
              where('familyId', '==', FAMILY_ID),
              limit(15)
            )
          );
          if (cancelled) return;
          const list = snap.docs
            .map((d) => ({
              id: d.id,
              ...(d.data() as Omit<PostComment, 'id'>),
            }))
            .sort((a, b) => {
              const ta = (a.createdAt as { seconds?: number })?.seconds || 0;
              const tb = (b.createdAt as { seconds?: number })?.seconds || 0;
              return ta - tb;
            });
          setCommentsByPost((prev) => ({
            ...prev,
            [p.id]: list,
          }));
        } catch {
          // Ignore transient offline error
        }
      })
    );
    return () => {
      cancelled = true;
    };
  }, [posts]);

  // Subscribe to comments and reactions breakdown of expanded post
  useEffect(() => {
    if (!expandedPostId) return;
    const qComments = query(
      collection(db, 'posts', expandedPostId, 'comments'),
      where('familyId', '==', FAMILY_ID),
      limit(100)
    );
    const unsubComments = onSnapshot(
      qComments,
      (snap) => {
        const list = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<PostComment, 'id'>),
          }))
          .sort((a, b) => {
            const ta = (a.createdAt as { seconds?: number })?.seconds || 0;
            const tb = (b.createdAt as { seconds?: number })?.seconds || 0;
            return ta - tb;
          });
        setCommentsByPost((prev) => ({
          ...prev,
          [expandedPostId]: list,
        }));
      },
      (err) => {
        console.warn(`posts/${expandedPostId}/comments snapshot warning:`, err.message);
      }
    );

    const qReactions = query(
      collection(db, 'posts', expandedPostId, 'reactions'),
      where('familyId', '==', FAMILY_ID),
      limit(100)
    );
    const unsubReactions = onSnapshot(
      qReactions,
      (snap) => {
        setReactionsByPost((prev) => ({
          ...prev,
          [expandedPostId]: snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<PostReaction, 'id'>),
          })),
        }));
      },
      () => undefined
    );

    return () => {
      unsubComments();
      unsubReactions();
    };
  }, [expandedPostId]);

  // Subscribe to user's conversations (Core Family Members only)
  useEffect(() => {
    if (!isCoreFamilyMember) {
      setConversations([]);
      return;
    }
    const q = query(
      collection(db, 'conversations'),
      where('familyId', '==', FAMILY_ID),
      where('participants', 'array-contains', currentUser.uid),
      limit(50)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        setConversations(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Conversation, 'id'>),
          }))
        );
      },
      (err) => {
        console.warn('conversations snapshot warning:', err.message);
        if (typeof navigator !== 'undefined' && navigator.onLine) {
          setChatError((prev) => prev || formatSocialError(err, 'Não foi possível carregar as conversas no momento.'));
        }
      }
    );
    return unsub;
  }, [currentUser.uid, isCoreFamilyMember]);

  const activeConvId = useMemo(() => {
    if (!selectedPeer) return null;
    return [currentUser.uid, selectedPeer.uid].sort().join('_');
  }, [currentUser.uid, selectedPeer]);

  const activeConvExistsInCache = useMemo(
    () => Boolean(activeConvId && conversations.some((c) => c.id === activeConvId)),
    [activeConvId, conversations]
  );

  // Subscribe to active 1-on-1 chat messages
  useEffect(() => {
    if (!activeConvId) {
      setMessages([]);
      return;
    }
    let unsub: (() => void) | undefined;
    let cancelled = false;

    async function watchChat() {
      let exists = activeConvExistsInCache;
      if (!exists && navigator.onLine) {
        try {
          const convSnap = await getDoc(doc(db, 'conversations', activeConvId!));
          exists = convSnap.exists();
        } catch {
          exists = false;
        }
      }
      if (cancelled || !exists) {
        setMessages([]);
        return;
      }
      const q = query(
        collection(db, 'conversations', activeConvId!, 'messages'),
        where('familyId', '==', FAMILY_ID),
        limit(120)
      );
      unsub = onSnapshot(
        q,
        (snap) => {
          const list = snap.docs
            .map((d) => ({
              id: d.id,
              ...(d.data() as Omit<ChatMessage, 'id'>),
            }))
            .sort((a, b) => {
              const ta = (a.createdAt as { seconds?: number })?.seconds || 0;
              const tb = (b.createdAt as { seconds?: number })?.seconds || 0;
              return ta - tb;
            });
          setMessages(list);
        },
        (err) => {
          console.warn(`conversations/${activeConvId}/messages snapshot warning:`, err.message);
          if (typeof navigator !== 'undefined' && navigator.onLine) {
            setChatError((prev) => prev || formatSocialError(err, 'Não foi possível carregar as mensagens desta conversa.'));
          }
        }
      );
    }

    void watchChat();
    return () => {
      cancelled = true;
      if (unsub) unsub();
    };
  }, [activeConvId, activeConvExistsInCache]);

  const handleFilesChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setPostError(null);
    const rawChosen = Array.from(e.target.files || []);
    if (rawChosen.length === 0) return;

    for (const f of rawChosen) {
      if (f.size > MAX_IMAGE_UPLOAD_BYTES) {
        setPostError(`A imagem "${f.name}" excede o limite de 15 MB por fotografia.`);
        e.target.value = '';
        return;
      }
    }

    try {
      const buffered = await cloneFileListToMemory(rawChosen);
      const combined = [...selectedFiles, ...buffered].slice(0, MAX_POST_IMAGES);
      if (selectedFiles.length + buffered.length > MAX_POST_IMAGES) {
        setPostError(`Máximo de ${MAX_POST_IMAGES} fotografias por publicação.`);
      }
      setSelectedFiles(combined);
      setPreviewUrls(combined.map((f) => URL.createObjectURL(f)));
      setSelectedPhotoCaptions((prev) =>
        combined.map((_, idx) => prev[idx] || '')
      );
    } catch {
      setPostError('Não foi possível ler os dados da imagem selecionada. Tente novamente.');
    } finally {
      e.target.value = '';
    }
  };

  const removeSelectedFile = (idx: number) => {
    const nextFiles = selectedFiles.filter((_, i) => i !== idx);
    setSelectedFiles(nextFiles);
    setPreviewUrls(nextFiles.map((f) => URL.createObjectURL(f)));
    setSelectedPhotoCaptions((prev) => prev.filter((_, i) => i !== idx));
  };

  const handlePublishPost = async (e: React.FormEvent) => {
    e.preventDefault();
    setPostError(null);
    setPostFeedback(null);
    if (!postContent.trim() && selectedFiles.length === 0) {
      setPostError('Escreva uma mensagem ou selecione pelo menos uma imagem para publicar.');
      return;
    }

    setPosting(true);
    try {
      let uploadedUrls: string[] = [];
      let totalSizeBytes = 0;

      if (selectedFiles.length > 0) {
        const uploadedList = await uploadFamilyImages(selectedFiles);
        uploadedUrls = uploadedList.map((r) => r.url);
        totalSizeBytes = uploadedList.reduce((acc, r) => acc + r.sizeBytes, 0);
      }

      const postId = `post_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const isLiveOnline = Boolean(navigator.onLine && auth.currentUser);
      const effectiveActorUid = auth.currentUser?.uid || currentUser.uid;
      const now = serverTimestamp();
      const cleanBody = sanitizeField(
        postContent.trim() || 'Partilha fotográfica familiar',
        FIELD_LIMITS.postContent
      );
      const { mentionedNames, mentionedMemberIds, mentionedUids } =
        extractMentionsFromText(cleanBody);

      const finalRelatedIds = Array.from(
        new Set([
          ...postRelatedMemberIds,
          ...(postRelatedToSelf && currentUser.linkedMemberId
            ? [currentUser.linkedMemberId]
            : []),
        ])
      ).slice(0, 25);

      const membersById = new Map(members.map((m) => [m.id, m]));
      const finalRelatedNames = finalRelatedIds
        .map((id) => membersById.get(id)?.fullName || '')
        .filter(Boolean)
        .map((n) => sanitizeField(n, 140))
        .slice(0, 25);

      const allParticipantMemberIds = Array.from(
        new Set([...mentionedMemberIds, ...finalRelatedIds])
      );
      const scopeResolved = resolveEventParticipantsLabel(allParticipantMemberIds, members);
      const visibleToUids = Array.from(
        new Set([effectiveActorUid, ...mentionedUids, ...scopeResolved.visibleToUids])
      ).slice(0, 30);
      const visibleToMemberIds = Array.from(
        new Set([
          ...(currentUser.linkedMemberId ? [currentUser.linkedMemberId] : []),
          ...scopeResolved.visibleToMemberIds,
        ])
      ).slice(0, 30);

      const cleanCaptions = uploadedUrls.map((_, idx) =>
        sanitizeField(selectedPhotoCaptions[idx] || '', FIELD_LIMITS.photoCaption)
      );
      const hasAnyCaption = cleanCaptions.some((c) => c.length > 0);
      const cleanReferenceDate = sanitizeField(postReferenceDate, 20);

      const basePayload: Record<string, unknown> = {
        familyId: FAMILY_ID,
        authorUid: effectiveActorUid,
        authorName: safeCurrentAuthorName,
        authorRole: currentUser.role,
        ...(postLocation.trim()
          ? { authorLocation: sanitizeField(postLocation, 100) }
          : {}),
        ...(postTitle.trim() ? { title: sanitizeField(postTitle, 160) } : {}),
        ...(cleanReferenceDate ? { referenceDate: cleanReferenceDate } : {}),
        content: cleanBody,
        ...(mentionedNames.length > 0 ? { mentionedNames } : {}),
        ...(mentionedMemberIds.length > 0 ? { mentionedMemberIds } : {}),
        ...(mentionedUids.length > 0 ? { mentionedUids } : {}),
        relatedToSelf: postRelatedToSelf,
        ...(finalRelatedIds.length > 0 ? { relatedMemberIds: finalRelatedIds } : {}),
        ...(finalRelatedNames.length > 0 ? { relatedMemberNames: finalRelatedNames } : {}),
        visibility: postVisibility,
        ...(postVisibility === 'private_mentions'
          ? { visibleToUids, visibleToMemberIds }
          : {}),
        ...(uploadedUrls.length > 0
          ? {
              imageUrl: uploadedUrls[0],
              imageUrls: uploadedUrls,
              ...(hasAnyCaption ? { photoCaptions: cleanCaptions } : {}),
              imageSizeBytes: totalSizeBytes,
            }
          : {}),
      };

      if (!isCoreFamilyMember && !canModerate) {
        const pendingPlain = {
          ...basePayload,
          moderationStatus: 'pending' as const,
        };
        if (!isLiveOnline) {
          enqueueOfflineReplay({
            label: 'Submissão de publicação pendente',
            collectionName: 'pendingPosts',
            docId: postId,
            opType: 'set',
            payload: pendingPlain,
            timestampFields: ['createdAt', 'updatedAt'],
          });
        } else {
          await fastCommit(
            'Submissão de publicação para aprovação',
            `pendingPosts/${postId}`,
            setDoc(doc(db, 'pendingPosts', postId), {
              ...pendingPlain,
              createdAt: now,
              updatedAt: now,
            })
          );
        }
        setPostFeedback(
          'A sua publicação foi enviada e aguarda aprovação do Administrador ou Mais Velho da Família.'
        );
        void recordAuditLog(
          { uid: effectiveActorUid, displayName: currentUser.displayName, role: currentUser.role },
          'SUBMETER_PUBLICACAO_PENDENTE',
          `Publicação submetida para moderação: ${postTitle || postContent.slice(0, 80)}`,
          postId
        );
      } else {
        const postPlain = {
          ...basePayload,
          reactionsCount: 0,
          commentsCount: 0,
          approvedForHome: false,
          approvedForOfficialDoc: false,
          moderationStatus: 'approved' as const,
        };
        if (!isLiveOnline) {
          enqueueOfflineReplay({
            label: `Nova publicação "${postTitle || currentUser.displayName}"`,
            collectionName: 'posts',
            docId: postId,
            opType: 'set',
            payload: postPlain,
            timestampFields: ['createdAt', 'updatedAt'],
          });
        } else {
          await fastCommit(
            'Nova publicação familiar',
            `posts/${postId}`,
            setDoc(doc(db, 'posts', postId), {
              ...postPlain,
              createdAt: now,
              updatedAt: now,
            })
          );
        }
        applyOptimisticCollectionCache<SocialPost>('posts', (prev) => [
          {
            id: postId,
            ...(postPlain as Omit<SocialPost, 'id'>),
            createdAt: { seconds: Math.floor(Date.now() / 1000) },
          },
          ...prev.filter((p) => p.id !== postId),
        ]);
        setPostFeedback(
          postVisibility === 'private_mentions'
            ? 'Publicação privada partilhada apenas para os membros mencionados (e seus documentos pessoais).'
            : isLiveOnline
            ? 'Publicação partilhada na Rede Familiar.'
            : 'Publicação guardada offline e adicionada à fila para sincronização automática.'
        );
        void recordAuditLog(
          { uid: effectiveActorUid, displayName: currentUser.displayName, role: currentUser.role },
          'NOVA_PUBLICACAO',
          `Nova publicação no mural (${postVisibility === 'private_mentions' ? 'Privada' : 'Família'}): ${postTitle || postContent.slice(0, 80)}`,
          postId
        );
      }

      setPostTitle('');
      setPostContent('');
      setShowPostMentionMenu(false);
      setSelectedFiles([]);
      setPreviewUrls([]);
      setSelectedPhotoCaptions([]);
      setPostRelatedToSelf(false);
      setPostRelatedMemberIds([]);
      setPostVisibility('family');
      setPostTagSearch('');
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Erro ao publicar.');
    } finally {
      setPosting(false);
    }
  };

  const handleToggleReaction = async (post: SocialPost, reactionType: ReactionType) => {
    const existing = myReactions[post.id];
    const reactionRef = doc(db, 'posts', post.id, 'reactions', currentUser.uid);
    const postRef = doc(db, 'posts', post.id);
    const isRemoving = Boolean(existing && existing.reactionType === reactionType);
    const nextCount = isRemoving
      ? Math.max(0, (post.reactionsCount || 1) - 1)
      : !existing
      ? (post.reactionsCount || 0) + 1
      : post.reactionsCount || 0;

    try {
      const reactionPayload = {
        familyId: FAMILY_ID,
        postId: post.id,
        uid: currentUser.uid,
        authorName: safeCurrentAuthorName,
        reactionType,
      };
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);

      if (!isOnline) {
        if (isRemoving) {
          enqueueOfflineReplay(
            {
              label: 'Remover reação',
              collectionName: `posts/${post.id}/reactions`,
              docId: currentUser.uid,
              opType: 'delete',
            },
            { silentToast: true }
          );
        } else {
          enqueueOfflineReplay(
            {
              label: 'Reação na publicação',
              collectionName: `posts/${post.id}/reactions`,
              docId: currentUser.uid,
              opType: 'set',
              payload: reactionPayload,
              timestampFields: ['createdAt'],
            },
            { silentToast: true }
          );
        }
        enqueueOfflineReplay(
          {
            label: 'Atualizar contagem de reações',
            collectionName: 'posts',
            docId: post.id,
            opType: 'update',
            payload: { reactionsCount: nextCount },
            timestampFields: ['updatedAt'],
          },
          { silentToast: true }
        );
      } else {
        const batch = writeBatch(db);
        if (isRemoving) {
          batch.delete(reactionRef);
          batch.update(postRef, {
            reactionsCount: increment(-1),
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(reactionRef, {
            ...reactionPayload,
            createdAt: serverTimestamp(),
          });
          if (!existing) {
            batch.update(postRef, {
              reactionsCount: increment(1),
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.update(postRef, {
              updatedAt: serverTimestamp(),
            });
          }
        }
        await fastCommit('Reação na publicação', `posts/${post.id}/reactions`, batch.commit(), {
          silentToast: true,
        });
      }

      if (isRemoving) {
        setMyReactions((prev) => ({ ...prev, [post.id]: null }));
      } else {
        const nextReaction: PostReaction = {
          id: currentUser.uid,
          ...reactionPayload,
          createdAt: { seconds: Math.floor(Date.now() / 1000) },
        };
        setMyReactions((prev) => ({ ...prev, [post.id]: nextReaction }));
      }
      applyOptimisticCollectionCache<SocialPost>('posts', (prev) =>
        prev.map((p) => (p.id === post.id ? { ...p, reactionsCount: nextCount } : p))
      );
    } catch (error) {
      console.error('Reaction error:', error);
      setPostError(formatSocialError(error, 'Não foi possível registar a reação.'));
    }
  };

  const handleAddComment = async (post: SocialPost) => {
    if (!isCoreFamilyMember && !canModerate) return;
    const text = (commentInputs[post.id] || '').trim();
    if (!text) return;
    try {
      const commentId = `cmt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const cleanComment = sanitizeField(text, FIELD_LIMITS.commentText);
      const { mentionedNames, mentionedMemberIds, mentionedUids } =
        extractMentionsFromText(cleanComment);
      const commentPayload = {
        familyId: FAMILY_ID,
        postId: post.id,
        authorUid: currentUser.uid,
        authorName: safeCurrentAuthorName,
        authorRole: currentUser.role,
        text: cleanComment,
        ...(mentionedNames.length > 0 ? { mentionedNames } : {}),
        ...(mentionedMemberIds.length > 0 ? { mentionedMemberIds } : {}),
        ...(mentionedUids.length > 0 ? { mentionedUids } : {}),
        approvedForHome: true,
      };
      const nextCount = (post.commentsCount || 0) + 1;
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);

      if (!isOnline) {
        enqueueOfflineReplay({
          label: 'Novo comentário',
          collectionName: `posts/${post.id}/comments`,
          docId: commentId,
          opType: 'set',
          payload: commentPayload,
          timestampFields: ['createdAt'],
        });
        enqueueOfflineReplay(
          {
            label: 'Atualizar contador de comentários',
            collectionName: 'posts',
            docId: post.id,
            opType: 'update',
            payload: { commentsCount: nextCount },
            timestampFields: ['updatedAt'],
          },
          { silentToast: true }
        );
      } else {
        const batch = writeBatch(db);
        batch.set(doc(db, 'posts', post.id, 'comments', commentId), {
          ...commentPayload,
          createdAt: serverTimestamp(),
        });
        batch.update(doc(db, 'posts', post.id), {
          commentsCount: increment(1),
          updatedAt: serverTimestamp(),
        });
        await fastCommit('Novo comentário', `posts/${post.id}/comments/${commentId}`, batch.commit());
      }

      const optimisticComment: PostComment = {
        id: commentId,
        ...commentPayload,
        createdAt: { seconds: Math.floor(Date.now() / 1000) },
      };
      setCommentsByPost((prev) => ({
        ...prev,
        [post.id]: [...(prev[post.id] || []), optimisticComment],
      }));
      applyOptimisticCollectionCache<SocialPost>('posts', (prev) =>
        prev.map((p) => (p.id === post.id ? { ...p, commentsCount: nextCount } : p))
      );
      setCommentInputs((prev) => ({ ...prev, [post.id]: '' }));
      setActiveCommentPostId(null);
    } catch (error) {
      console.error('Comment error:', error);
      setPostError(formatSocialError(error, 'Não foi possível publicar o comentário.'));
    }
  };

  const handleToggleHomeApproval = async (post: SocialPost) => {
    if (!canModerate) return;
    if (post.visibility === 'private_mentions') {
      setPostError('Publicações privadas não podem ser destacadas na Página Principal.');
      return;
    }
    const postImages = Array.from(
      new Set(getPostImages(post).map((u) => (u || '').trim()).filter(Boolean))
    );
    if (!post.approvedForHome && postImages.length === 0) {
      setPostError(
        'Apenas publicações com pelo menos uma fotografia real podem ser aprovadas para a Página Principal.'
      );
      return;
    }

    try {
      const nextApproved = !post.approvedForHome;
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      const safeReactionsCount = post.reactionsCount || 0;
      const safeCommentsCount = post.commentsCount || 0;

      const rawTitle = sanitizeField(post.title || '', 160);
      const safeHighlightTitle =
        rawTitle.length >= 2 ? rawTitle : sanitizeField(`Momento por ${post.authorName || 'Familiar'}`, 160);
      const rawCaption = sanitizeField(post.content || '', 580);
      const safeHighlightCaption =
        rawCaption.length >= 2 ? rawCaption : 'Registo fotográfico da Família Ne Nkanga.';
      const rawPostAuthor = sanitizeField(post.authorName || '', 120);
      const safePostAuthor = rawPostAuthor.length >= 2 ? rawPostAuthor : 'Membro Familiar';

      if (!isOnline) {
        enqueueOfflineReplay({
          label: nextApproved ? 'Aprovar para página inicial' : 'Remover da página inicial',
          collectionName: 'posts',
          docId: post.id,
          opType: 'update',
          payload: { approvedForHome: nextApproved, approvedBy: currentUser.uid },
          timestampFields: ['updatedAt'],
        });
        if (nextApproved) {
          enqueueOfflineReplay(
            {
              label: 'Publicar destaque na página inicial',
              collectionName: 'publicHighlights',
              docId: post.id,
              opType: 'set',
              payload: {
                familyId: FAMILY_ID,
                sourcePostId: post.id,
                title: safeHighlightTitle,
                caption: safeHighlightCaption,
                imageUrl: postImages[0],
                imageUrls: postImages,
                authorName: safePostAuthor,
                reactionsCount: safeReactionsCount,
                commentsCount: safeCommentsCount,
                approvedForPublic: true,
                approvedByUid: currentUser.uid,
                approvedByName: safeCurrentAuthorName,
              },
              timestampFields: ['publishedAt'],
            },
            { silentToast: true }
          );
        } else {
          enqueueOfflineReplay(
            {
              label: 'Remover destaque da página inicial',
              collectionName: 'publicHighlights',
              docId: post.id,
              opType: 'delete',
            },
            { silentToast: true }
          );
        }
      } else {
        const batch = writeBatch(db);
        batch.update(doc(db, 'posts', post.id), {
          approvedForHome: nextApproved,
          approvedBy: currentUser.uid,
          updatedAt: serverTimestamp(),
        });

        if (nextApproved) {
          let topCommentText: string | undefined;
          try {
            const cmtSnap = await getDocs(
              query(
                collection(db, 'posts', post.id, 'comments'),
                where('familyId', '==', FAMILY_ID),
                limit(1)
              )
            );
            if (!cmtSnap.empty) {
              const c = cmtSnap.docs[0].data() as PostComment;
              topCommentText = `${c.authorName || 'Membro'}: ${(c.text || '').slice(0, 140)}`;
            }
          } catch {
            topCommentText = undefined;
          }

          batch.set(doc(db, 'publicHighlights', post.id), {
            familyId: FAMILY_ID,
            sourcePostId: post.id,
            title: safeHighlightTitle,
            caption: safeHighlightCaption,
            imageUrl: postImages[0],
            imageUrls: postImages,
            authorName: safePostAuthor,
            reactionsCount: safeReactionsCount,
            commentsCount: safeCommentsCount,
            ...(topCommentText ? { featuredComment: topCommentText } : {}),
            approvedForPublic: true,
            approvedByUid: currentUser.uid,
            approvedByName: safeCurrentAuthorName,
            publishedAt: serverTimestamp(),
          });
        } else {
          batch.delete(doc(db, 'publicHighlights', post.id));
        }

        await fastCommit(
          nextApproved ? 'Aprovação para página inicial' : 'Remoção da página inicial',
          `publicHighlights/${post.id}`,
          batch.commit()
        );
      }

      applyOptimisticCollectionCache<SocialPost>('posts', (prev) =>
        prev.map((p) => (p.id === post.id ? { ...p, approvedForHome: nextApproved } : p))
      );
      if (isOnline) {
        void markFsMediaPublic(postImages, nextApproved);
      }
      void recordAuditLog(
        { uid: currentUser.uid, displayName: currentUser.displayName, role: currentUser.role },
        nextApproved ? 'APROVAR_DESTAQUE_INICIO' : 'REMOVER_DESTAQUE_INICIO',
        `Publicação "${post.title || post.authorName}" ${nextApproved ? 'aprovada para página inicial' : 'removida da página inicial'}.`,
        post.id
      );
    } catch (error) {
      console.error('Home approval error:', error);
      setPostError(formatSocialError(error, 'Não foi possível atualizar a aprovação da página inicial.'));
    }
  };

  const handleToggleOfficialApproval = async (post: SocialPost) => {
    if (!canModerate) return;
    if (post.visibility === 'private_mentions') {
      setPostError('Publicações privadas apenas entram nos documentos pessoais dos membros mencionados.');
      return;
    }
    try {
      const nextOfficial = !post.approvedForOfficialDoc;
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: 'Documento oficial da família',
          collectionName: 'posts',
          docId: post.id,
          opType: 'update',
          payload: { approvedForOfficialDoc: nextOfficial, approvedBy: currentUser.uid },
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          'Documento oficial da família',
          `posts/${post.id}`,
          updateDoc(doc(db, 'posts', post.id), {
            approvedForOfficialDoc: nextOfficial,
            approvedBy: currentUser.uid,
            updatedAt: serverTimestamp(),
          })
        );
      }
      applyOptimisticCollectionCache<SocialPost>('posts', (prev) =>
        prev.map((p) => (p.id === post.id ? { ...p, approvedForOfficialDoc: nextOfficial } : p))
      );
      void recordAuditLog(
        { uid: currentUser.uid, displayName: currentUser.displayName, role: currentUser.role },
        nextOfficial ? 'APROVAR_PUBLICACAO_DOSSIER' : 'REMOVER_PUBLICACAO_DOSSIER',
        `Publicação "${post.title || post.authorName}" ${nextOfficial ? 'incluída no' : 'removida do'} Dossiê Oficial.`,
        post.id
      );
    } catch (error) {
      console.error('Official approval error:', error);
      setPostError(formatSocialError(error, 'Não foi possível atualizar o estado no Documento Oficial.'));
    }
  };

  const handleSavePostEdit = async (post: SocialPost) => {
    if (!canModerate && post.authorUid !== currentUser.uid) return;
    const cleanBody = sanitizeField(editPostContent, FIELD_LIMITS.postContent);
    if (!cleanBody) {
      setPostError('O conteúdo da publicação não pode ficar vazio.');
      return;
    }
    const isLiveOnline = Boolean(navigator.onLine && auth.currentUser);
    setSavingPostEdit(true);
    setPostError(null);
    try {
      const { mentionedNames, mentionedMemberIds, mentionedUids } =
        extractMentionsFromText(cleanBody);
      const finalRelatedIds = Array.from(
        new Set([
          ...editPostRelatedMemberIds,
          ...(editPostRelatedToSelf && currentUser.linkedMemberId
            ? [currentUser.linkedMemberId]
            : []),
        ])
      ).slice(0, 25);
      const membersById = new Map(members.map((m) => [m.id, m]));
      const finalRelatedNames = finalRelatedIds
        .map((id) => membersById.get(id)?.fullName || '')
        .filter(Boolean)
        .map((n) => sanitizeField(n, 140))
        .slice(0, 25);

      const allParticipantIds = Array.from(
        new Set([...mentionedMemberIds, ...finalRelatedIds])
      );
      const scopeResolved = resolveEventParticipantsLabel(allParticipantIds, members);
      const visibleToUids =
        editPostVisibility === 'private_mentions'
          ? Array.from(
              new Set([post.authorUid, currentUser.uid, ...mentionedUids, ...scopeResolved.visibleToUids])
            ).slice(0, 30)
          : [];
      const visibleToMemberIds =
        editPostVisibility === 'private_mentions'
          ? Array.from(
              new Set([
                ...(currentUser.linkedMemberId ? [currentUser.linkedMemberId] : []),
                ...scopeResolved.visibleToMemberIds,
              ])
            ).slice(0, 30)
          : [];

      const updatePlain: Record<string, unknown> = {
        title: sanitizeField(editPostTitle, 160),
        referenceDate: sanitizeField(editPostReferenceDate, 20),
        content: cleanBody,
        mentionedNames,
        mentionedMemberIds,
        mentionedUids,
        relatedToSelf: editPostRelatedToSelf,
        relatedMemberIds: finalRelatedIds,
        relatedMemberNames: finalRelatedNames,
        visibility: editPostVisibility,
        visibleToUids,
        visibleToMemberIds,
        ...(canModerate && editPostVisibility === 'private_mentions'
          ? { approvedForHome: false, approvedForOfficialDoc: false }
          : {}),
      };

      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: 'Edição de publicação',
          collectionName: 'posts',
          docId: post.id,
          opType: 'update',
          payload: updatePlain,
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          'Edição de publicação',
          `posts/${post.id}`,
          updateDoc(doc(db, 'posts', post.id), {
            ...updatePlain,
            updatedAt: serverTimestamp(),
          })
        );
        if (canModerate && editPostVisibility === 'private_mentions' && post.approvedForHome) {
          void deleteDoc(doc(db, 'publicHighlights', post.id)).catch(() => undefined);
        }
      }

      applyOptimisticCollectionCache<SocialPost>('posts', (prev) =>
        prev.map((p) => (p.id === post.id ? ({ ...p, ...updatePlain } as SocialPost) : p))
      );

      setEditingPostId(null);
      void recordAuditLog(
        { uid: currentUser.uid, displayName: currentUser.displayName, role: currentUser.role },
        'EDITAR_PUBLICACAO',
        `Publicação editada: "${sanitizeField(editPostTitle, 100) || post.authorName}"`,
        post.id
      );
    } catch (error) {
      console.error('Post edit error:', error);
      setPostError(formatSocialError(error, 'Não foi possível guardar a edição da publicação.'));
    } finally {
      setSavingPostEdit(false);
    }
  };

  const handleDeletePost = async (post: SocialPost) => {
    if (!canModerate && post.authorUid !== currentUser.uid) return;
    const isLiveOnline = Boolean(navigator.onLine && auth.currentUser);
    try {
      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: 'Remoção de publicação',
          collectionName: 'posts',
          docId: post.id,
          opType: 'delete',
        });
      } else {
        await fastCommit(
          'Remoção de publicação',
          `posts/${post.id}`,
          deleteDoc(doc(db, 'posts', post.id))
        );
        if (post.approvedForHome) {
          void deleteDoc(doc(db, 'publicHighlights', post.id)).catch(() => undefined);
        }
      }
      applyOptimisticCollectionCache<SocialPost>('posts', (prev) =>
        prev.filter((p) => p.id !== post.id)
      );
      void recordAuditLog(
        { uid: currentUser.uid, displayName: currentUser.displayName, role: currentUser.role },
        'ELIMINAR_PUBLICACAO',
        `Publicação de ${post.authorName || 'Membro'} removida (${post.title || (post.content || '').slice(0, 60)}).`,
        post.id
      );
    } catch (error) {
      console.error('Delete post error:', error);
      setPostError(formatSocialError(error, 'Não foi possível apagar a publicação.'));
    }
  };

  const handleApprovePendingPost = async (pp: PendingPost) => {
    if (!canModerate) return;
    setProcessingPendingId(pp.id);
    setPostError(null);
    try {
      const postPayload = {
        familyId: FAMILY_ID,
        authorUid: pp.authorUid,
        authorName: pp.authorName,
        authorRole: pp.authorRole,
        ...(pp.authorLocation ? { authorLocation: pp.authorLocation } : {}),
        ...(pp.title ? { title: pp.title } : {}),
        ...(pp.referenceDate ? { referenceDate: pp.referenceDate } : {}),
        content: pp.content,
        ...(pp.imageUrl ? { imageUrl: pp.imageUrl } : {}),
        ...(pp.imageUrls ? { imageUrls: pp.imageUrls } : {}),
        ...(pp.photoCaptions ? { photoCaptions: pp.photoCaptions } : {}),
        ...(pp.imageSizeBytes !== undefined ? { imageSizeBytes: pp.imageSizeBytes } : {}),
        ...(pp.mentionedNames ? { mentionedNames: pp.mentionedNames } : {}),
        ...(pp.mentionedMemberIds ? { mentionedMemberIds: pp.mentionedMemberIds } : {}),
        ...(pp.mentionedUids ? { mentionedUids: pp.mentionedUids } : {}),
        ...(pp.relatedToSelf !== undefined ? { relatedToSelf: pp.relatedToSelf } : {}),
        ...(pp.relatedMemberIds ? { relatedMemberIds: pp.relatedMemberIds } : {}),
        ...(pp.relatedMemberNames ? { relatedMemberNames: pp.relatedMemberNames } : {}),
        reactionsCount: 0,
        commentsCount: 0,
        approvedForHome: false,
        approvedForOfficialDoc: false,
        approvedBy: currentUser.uid,
        moderationStatus: 'approved' as const,
      };
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Aprovar publicação de ${pp.authorName}`,
          collectionName: 'posts',
          docId: pp.id,
          opType: 'set',
          payload: postPayload,
          timestampFields: ['createdAt', 'updatedAt'],
        });
        enqueueOfflineReplay(
          {
            label: 'Limpar fila de moderação',
            collectionName: 'pendingPosts',
            docId: pp.id,
            opType: 'delete',
          },
          { silentToast: true }
        );
      } else {
        const now = serverTimestamp();
        const batch = writeBatch(db);
        batch.set(doc(db, 'posts', pp.id), {
          ...postPayload,
          createdAt: now,
          updatedAt: now,
        });
        batch.delete(doc(db, 'pendingPosts', pp.id));
        await fastCommit(
          'Aprovação de publicação pendente',
          `posts/${pp.id}`,
          batch.commit()
        );
      }
      const nowSec = Math.floor(Date.now() / 1000);
      applyOptimisticCollectionCache<SocialPost>('posts', (prev) => [
        {
          id: pp.id,
          ...postPayload,
          createdAt: { seconds: nowSec },
          updatedAt: { seconds: nowSec },
        },
        ...prev.filter((p) => p.id !== pp.id),
      ]);
      applyOptimisticCollectionCache<PendingPost>('pendingPosts', (prev) =>
        prev.filter((item) => item.id !== pp.id)
      );
      void recordAuditLog(
        { uid: currentUser.uid, displayName: currentUser.displayName, role: currentUser.role },
        'APROVAR_PUBLICACAO_PENDENTE',
        `Publicação pendente de ${pp.authorName} aprovada no mural.`,
        pp.id
      );
      setPostFeedback(
        !isOnline
          ? `Publicação de ${pp.authorName} aprovada offline e pronta para sincronizar.`
          : `Publicação de ${pp.authorName} aprovada e publicada no mural.`
      );
    } catch (error) {
      console.error('Approve pending post error:', error);
      setPostError(formatSocialError(error, 'Não foi possível aprovar a publicação pendente.'));
    } finally {
      setProcessingPendingId(null);
    }
  };

  const handleRejectPendingPost = async (pp: PendingPost) => {
    if (!canModerate && pp.authorUid !== currentUser.uid) return;
    setProcessingPendingId(pp.id);
    try {
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: 'Remoção de publicação pendente',
          collectionName: 'pendingPosts',
          docId: pp.id,
          opType: 'delete',
        });
      } else {
        await fastCommit(
          'Remoção de publicação pendente',
          `pendingPosts/${pp.id}`,
          deleteDoc(doc(db, 'pendingPosts', pp.id))
        );
      }
      applyOptimisticCollectionCache<PendingPost>('pendingPosts', (prev) =>
        prev.filter((item) => item.id !== pp.id)
      );
      void recordAuditLog(
        { uid: currentUser.uid, displayName: currentUser.displayName, role: currentUser.role },
        'RECUSAR_PUBLICACAO_PENDENTE',
        `Publicação pendente de ${pp.authorName} recusada/removida.`,
        pp.id
      );
    } catch (error) {
      console.error('Reject pending post error:', error);
      setPostError(formatSocialError(error, 'Não foi possível remover a publicação pendente.'));
    } finally {
      setProcessingPendingId(null);
    }
  };

  const handleSendChatMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    setChatError(null);
    if (!selectedPeer || !activeConvId) return;
    if (!chatText.trim() && !chatFile) return;

    setSendingChat(true);
    try {
      let imageUrl: string | undefined;
      if (chatFile) {
        const up = await uploadFamilyImage(chatFile);
        imageUrl = up.url;
      }

      const convRef = doc(db, 'conversations', activeConvId);
      let convExists = activeConvExistsInCache;
      if (!convExists && navigator.onLine && auth.currentUser) {
        try {
          const convSnap = await getDoc(convRef);
          convExists = convSnap.exists();
        } catch {
          convExists = false;
        }
      }

      const summaryText = sanitizeField(
        chatText.trim() || 'Imagem partilhada',
        400
      );
      const participants = [currentUser.uid, selectedPeer.uid].sort();
      const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const msgPayload = {
        familyId: FAMILY_ID,
        convId: activeConvId,
        senderUid: currentUser.uid,
        senderName: safeCurrentAuthorName,
        text: sanitizeField(chatText.trim() || 'Fotografia enviada', 1500),
        ...(imageUrl ? { imageUrl } : {}),
      };

      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        if (!convExists) {
          enqueueOfflineReplay(
            {
              label: `Conversa com ${selectedPeer.displayName}`,
              collectionName: 'conversations',
              docId: activeConvId,
              opType: 'set',
              payload: {
                familyId: FAMILY_ID,
                participants,
                lastMessage: summaryText,
                lastSenderUid: currentUser.uid,
              },
              merge: true,
              timestampFields: ['createdAt', 'updatedAt'],
            },
            { silentToast: true }
          );
        } else {
          enqueueOfflineReplay(
            {
              label: `Atualizar conversa com ${selectedPeer.displayName}`,
              collectionName: 'conversations',
              docId: activeConvId,
              opType: 'update',
              payload: {
                lastMessage: summaryText,
                lastSenderUid: currentUser.uid,
              },
              timestampFields: ['updatedAt'],
            },
            { silentToast: true }
          );
        }
        enqueueOfflineReplay({
          label: `Mensagem para ${selectedPeer.displayName}`,
          collectionName: `conversations/${activeConvId}/messages`,
          docId: msgId,
          opType: 'set',
          payload: msgPayload,
          timestampFields: ['createdAt'],
        });
      } else {
        const now = serverTimestamp();
        const batch = writeBatch(db);
        if (!convExists) {
          batch.set(convRef, {
            familyId: FAMILY_ID,
            participants,
            lastMessage: summaryText,
            lastSenderUid: currentUser.uid,
            createdAt: now,
            updatedAt: now,
          });
        } else {
          batch.update(convRef, {
            lastMessage: summaryText,
            lastSenderUid: currentUser.uid,
            updatedAt: now,
          });
        }
        batch.set(doc(db, 'conversations', activeConvId, 'messages', msgId), {
          ...msgPayload,
          createdAt: now,
        });
        await fastCommit(
          `Mensagem para ${selectedPeer.displayName}`,
          `conversations/${activeConvId}/messages/${msgId}`,
          batch.commit(),
          { silentToast: navigator.onLine }
        );
      }

      const nowSec = Math.floor(Date.now() / 1000);
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== msgId),
        {
          id: msgId,
          ...msgPayload,
          createdAt: { seconds: nowSec },
        },
      ]);
      setConversations((prev) => {
        const exists = prev.some((c) => c.id === activeConvId);
        if (exists) {
          return prev.map((c) =>
            c.id === activeConvId
              ? {
                  ...c,
                  lastMessage: summaryText,
                  lastSenderUid: currentUser.uid,
                  updatedAt: { seconds: nowSec },
                }
              : c
          );
        }
        return [
          {
            id: activeConvId,
            familyId: FAMILY_ID,
            participants,
            lastMessage: summaryText,
            lastSenderUid: currentUser.uid,
            createdAt: { seconds: nowSec },
            updatedAt: { seconds: nowSec },
          },
          ...prev,
        ];
      });

      setChatText('');
      setChatFile(null);
      setChatFilePreview(null);
    } catch (error) {
      console.error('Send chat message error:', error);
      setChatError(formatSocialError(error, 'Não foi possível enviar a mensagem.'));
    } finally {
      setSendingChat(false);
    }
  };

  const conversationByPeerUid = useMemo(() => {
    const map = new Map<string, Conversation>();
    for (const c of conversations) {
      const peerUid = (c.participants || []).find((uid) => uid !== currentUser.uid);
      if (peerUid) map.set(peerUid, c);
    }
    return map;
  }, [conversations, currentUser.uid]);

  const activeDirectoryPeers = useMemo(
    () => directory.filter((m) => m.uid !== currentUser.uid && m.status === 'active'),
    [directory, currentUser.uid]
  );

  const onlinePeersCount = useMemo(
    () => activeDirectoryPeers.filter((m) => isPeerOnline(m)).length,
    [activeDirectoryPeers]
  );

  const privacyViewer = useMemo(
    () => buildPrivacyViewer(currentUser, members),
    [currentUser, members]
  );

  const visiblePosts = useMemo(
    () => posts.filter((p) => isPostVisibleToViewer(p, privacyViewer)),
    [posts, privacyViewer]
  );

  const filteredPosts = useMemo(() => {
    const q = normalizeText(postSearchQuery);
    return visiblePosts.filter((p) => {
      if (feedFilter === 'photos' && getPostImages(p).length === 0) return false;
      if (feedFilter === 'home' && !p.approvedForHome) return false;
      if (feedFilter === 'official' && !p.approvedForOfficialDoc) return false;
      if (!q) return true;
      const hay = normalizeText(
        [
          p.title || '',
          p.content || '',
          p.authorName || '',
          p.authorLocation || '',
          ...(p.mentionedNames || []),
          ...(p.relatedMemberNames || []),
        ].join(' ')
      );
      return hay.includes(q);
    });
  }, [visiblePosts, feedFilter, postSearchQuery]);

  const otherMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return activeDirectoryPeers
      .filter((m) => (presenceFilter === 'online' ? isPeerOnline(m) : true))
      .filter(
        (m) =>
          !q ||
          (m.displayName || '').toLowerCase().includes(q) ||
          (m.username || '').toLowerCase().includes(q) ||
          (m.village || '').toLowerCase().includes(q) ||
          (m.country || '').toLowerCase().includes(q) ||
          (m.provinceOrCity || '').toLowerCase().includes(q)
      )
      .sort((a, b) => {
        const oa = isPeerOnline(a) ? 1 : 0;
        const ob = isPeerOnline(b) ? 1 : 0;
        if (oa !== ob) return ob - oa;
        return (a.displayName || '').localeCompare(b.displayName || '');
      });
  }, [activeDirectoryPeers, presenceFilter, memberSearch]);

  return (
    <div className="space-y-6">
      {/* Header & Mode Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0A2E6E]">
            {isCoreFamilyMember
              ? 'Rede Social & Conversas da Família'
              : 'Rede Social da Família (Amigos & Convidados)'}
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            {isCoreFamilyMember
              ? 'Publique várias fotos por publicação (até 15 MB cada), reaja, comente e veja membros online no chat.'
              : 'Veja e reaja às publicações da família. As suas publicações são enviadas para aprovação do Administrador ou Mais Velho.'}
          </p>
        </div>

        <div className="flex items-center p-1 bg-white rounded-lg border border-[#DCE6F5] w-fit">
          <button
            type="button"
            onClick={() => setTab('feed')}
            className={`px-4 py-2 text-xs font-bold rounded-md transition-colors whitespace-nowrap shrink-0 ${
              tab === 'feed' ? 'bg-[#155EEF] text-white' : 'text-slate-600 hover:text-[#0A2E6E]'
            }`}
          >
            Mural & Publicações ({visiblePosts.length})
          </button>
          {isCoreFamilyMember && (
            <button
              type="button"
              onClick={() => setTab('chat')}
              className={`px-4 py-2 text-xs font-bold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                tab === 'chat' ? 'bg-[#155EEF] text-white' : 'text-slate-600 hover:text-[#0A2E6E]'
              }`}
            >
              Chat ({onlinePeersCount} online · {activeDirectoryPeers.length})
            </button>
          )}
        </div>
      </div>

      {/* FEED TAB */}
      {tab === 'feed' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Compose Multi-Photo Card */}
          <form
            onSubmit={handlePublishPost}
            className="lg:col-span-5 bg-white border border-[#DCE6F5] rounded-2xl p-5 space-y-4 lg:sticky lg:top-20"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2 text-[#0A2E6E]">
                <Sparkles className="w-4 h-4 text-[#F4B400]" />
                <h2 className="text-base font-bold">
                  {isCoreFamilyMember
                    ? 'Nova Publicação Familiar'
                    : 'Submeter Publicação p/ Aprovação'}
                </h2>
              </div>
              <span className="text-xs text-slate-500">Até {MAX_POST_IMAGES} fotos · 15 MB</span>
            </div>

            {!isCoreFamilyMember && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                Como <strong>Amigo / Convidado</strong>, a sua publicação ficará visível no mural após aprovação do Administrador ou Mais Velho da Família.
              </div>
            )}

            {postError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {postError}
              </div>
            )}
            {postFeedback && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-medium">
                {postFeedback}
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Título (Opcional)
              </label>
              <input
                type="text"
                value={postTitle}
                onChange={(e) => setPostTitle(e.target.value)}
                maxLength={160}
                placeholder="Ex: Encontro na Aldeia Tanga"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
              />
            </div>

            <div className="relative">
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-semibold text-slate-700">
                  Mensagem * (Use @ para identificar membros)
                </label>
                {mentionCatalog.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const prefix =
                        postContent && !/\s$/.test(postContent) ? `${postContent} @` : `${postContent}@`;
                      setPostContent(prefix);
                      setPostCursorPos(prefix.length);
                      setShowPostMentionMenu(true);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#155EEF] hover:underline"
                  >
                    <AtSign className="w-3 h-3" />
                    <span>Identificar membro</span>
                  </button>
                )}
              </div>
              <ChronologicalMarkerBar value={postContent} onChange={setPostContent} className="mb-1.5" />
              <textarea
                rows={4}
                value={postContent}
                onChange={(e) => {
                  setPostContent(e.target.value);
                  setPostCursorPos(e.target.selectionStart);
                  setShowPostMentionMenu(true);
                }}
                onClick={(e) => setPostCursorPos(e.currentTarget.selectionStart)}
                onBlur={() => setTimeout(() => setShowPostMentionMenu(false), 180)}
                maxLength={FIELD_LIMITS.postContent}
                placeholder="Partilhe novidades, histórias ou escreva @Nome para identificar familiares..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
              />
              {postMentionTrigger && (
                <div className="absolute left-0 right-0 top-full mt-1 z-30 bg-white border border-[#DCE6F5] rounded-xl shadow-lg max-h-48 overflow-y-auto">
                  {postMentionTrigger.matches.map((cand) => (
                    <button
                      key={cand.key}
                      type="button"
                      onMouseDown={() => {
                        const before = postContent.slice(0, postMentionTrigger.startIdx);
                        const after = postContent.slice(postMentionTrigger.endIdx);
                        const nextText = `${before}@${cand.displayName} ${after}`;
                        setPostContent(nextText);
                        setPostCursorPos(before.length + cand.displayName.length + 2);
                        setShowPostMentionMenu(false);
                      }}
                      className="w-full text-left px-3 py-2 text-xs hover:bg-blue-50 flex items-center justify-between gap-2 border-b last:border-b-0 border-slate-100"
                    >
                      <span className="font-bold text-[#0A2E6E] truncate">
                        @{cand.displayName}
                      </span>
                      <span className="text-[11px] text-slate-500 shrink-0">
                        {cand.subtitle}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Data do Acontecimento / Ref.
                </label>
                <input
                  type="date"
                  value={postReferenceDate}
                  onChange={(e) => setPostReferenceDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Local
                </label>
                <input
                  type="text"
                  value={postLocation}
                  onChange={(e) => setPostLocation(e.target.value)}
                  maxLength={100}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Fotografias (Pode selecionar várias ao mesmo tempo — Máx. 15 MB/foto)
              </label>
              <label className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-dashed border-[#155EEF]/50 bg-[#F2F6FC] text-xs font-semibold text-[#0A2E6E] cursor-pointer hover:bg-blue-50 transition-colors">
                <Upload className="w-4 h-4 text-[#155EEF]" />
                <span>
                  {selectedFiles.length > 0
                    ? `${selectedFiles.length} foto(s) selecionada(s) — adicionar mais`
                    : 'Escolher uma ou várias fotografias (até 15 MB)'}
                </span>
                <input
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  onChange={handleFilesChange}
                  className="hidden"
                />
              </label>

              {previewUrls.length > 0 && (
                <div className="space-y-2 mt-3">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {previewUrls.map((url, idx) => (
                      <div
                        key={url + idx}
                        className="rounded-xl overflow-hidden border border-[#DCE6F5] bg-slate-50 flex flex-col"
                      >
                        <div className="relative aspect-square bg-slate-100">
                          <img
                            src={url}
                            alt={`Pré-visualização ${idx + 1}`}
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-slate-900/75 text-white text-[10px] font-bold tabular-nums">
                            #{idx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeSelectedFile(idx)}
                            aria-label="Remover imagem"
                            className="absolute top-1 right-1 p-1 rounded-md bg-slate-900/80 text-white hover:bg-red-600 transition-colors"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                        <input
                          type="text"
                          value={selectedPhotoCaptions[idx] || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSelectedPhotoCaptions((prev) => {
                              const next = [...prev];
                              next[idx] = val;
                              return next;
                            });
                          }}
                          maxLength={FIELD_LIMITS.photoCaption}
                          placeholder={`Descrição foto ${idx + 1} (opcional)`}
                          className="w-full px-2 py-1 text-[11px] bg-white border-t border-[#DCE6F5] focus:outline-none"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Related to Self / Family Members Tagging */}
            <div className="p-3.5 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] space-y-2.5">
              <label className="flex items-center gap-2 text-xs font-semibold text-[#0A2E6E] cursor-pointer">
                <input
                  type="checkbox"
                  checked={postRelatedToSelf}
                  onChange={(e) => setPostRelatedToSelf(e.target.checked)}
                  className="rounded border-slate-300 text-[#155EEF]"
                />
                <span>Esta publicação / foto é sobre mim</span>
              </label>

              {members.length > 0 && (
                <div className="space-y-2">
                  <input
                    type="text"
                    value={postTagSearch}
                    onChange={(e) => setPostTagSearch(e.target.value)}
                    placeholder="Identificar familiares na foto ou publicação..."
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                  />
                  {postRelatedMemberIds.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {postRelatedMemberIds.map((id) => {
                        const m = members.find((item) => item.id === id);
                        if (!m) return null;
                        return (
                          <span
                            key={id}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-[#155EEF]/30 text-[11px] font-semibold text-[#0A2E6E]"
                          >
                            <span>{m.fullName}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setPostRelatedMemberIds((prev) => prev.filter((x) => x !== id))
                              }
                              aria-label={`Remover ${m.fullName}`}
                              className="text-slate-400 hover:text-red-600"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                  {postTagSearch.trim().length > 0 && (
                    <div className="bg-white border border-slate-200 rounded-lg max-h-36 overflow-y-auto divide-y divide-slate-100">
                      {members
                        .filter((m) =>
                          normalizeText(m.fullName).includes(normalizeText(postTagSearch))
                        )
                        .filter((m) => !postRelatedMemberIds.includes(m.id))
                        .slice(0, 6)
                        .map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              setPostRelatedMemberIds((prev) =>
                                prev.length < 25 ? [...prev, m.id] : prev
                              );
                              setPostTagSearch('');
                            }}
                            className="w-full text-left px-3 py-1.5 text-xs hover:bg-blue-50 flex items-center justify-between gap-2"
                          >
                            <span className="font-semibold text-[#0A2E6E] truncate">
                              {m.fullName}
                            </span>
                            <span className="text-[10px] text-slate-500 shrink-0">
                              {m.memberCode}
                              {m.vitalStatus === 'deceased' ? ' · Em Memória' : ''}
                            </span>
                          </button>
                        ))}
                    </div>
                  )}
                </div>
              )}

              {isCoreFamilyMember && (
                <div className="pt-2 border-t border-[#DCE6F5] space-y-1.5">
                  <span className="block text-xs font-bold text-[#0A2E6E]">
                    Privacidade da Publicação
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setPostVisibility('family')}
                      className={`px-3 py-2 rounded-lg text-left text-xs border transition-colors ${
                        postVisibility === 'family'
                          ? 'bg-[#0A2E6E] text-white border-[#0A2E6E] font-bold'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-blue-50'
                      }`}
                    >
                      Toda a Família
                    </button>
                    <button
                      type="button"
                      onClick={() => setPostVisibility('private_mentions')}
                      className={`px-3 py-2 rounded-lg text-left text-xs border transition-colors ${
                        postVisibility === 'private_mentions'
                          ? 'bg-amber-600 text-white border-amber-600 font-bold'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-amber-50'
                      }`}
                    >
                      Privado · Apenas Membros Mencionados (@)
                    </button>
                  </div>
                  {postVisibility === 'private_mentions' && (
                    <p className="text-[11px] text-amber-800 leading-snug">
                      Apenas o autor e os membros identificados (@nome ou selecionados acima) vêem esta publicação, entrando apenas nos respetivos dossiês pessoais.
                    </p>
                  )}
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={posting}
              className="w-full py-2.5 px-4 rounded-lg bg-[#155EEF] text-white text-sm font-bold hover:bg-[#0A2E6E] disabled:opacity-60 transition-colors flex items-center justify-center gap-2"
            >
              <Send className="w-4 h-4" />
              <span>{posting ? 'A enviar fotografias...' : 'Publicar na Rede Familiar'}</span>
            </button>
          </form>

          {/* Posts Feed */}
          <div className="lg:col-span-7 space-y-5">
            {/* Feed Filter Bar & Search */}
            <div className="bg-white border border-[#DCE6F5] rounded-2xl p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { id: 'all', label: `Todas (${visiblePosts.length})` },
                    { id: 'photos', label: 'Com Fotos' },
                    { id: 'home', label: 'Página Principal' },
                    { id: 'official', label: 'Doc. Oficial' },
                  ].map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setFeedFilter(item.id as typeof feedFilter)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                        feedFilter === item.id
                          ? 'bg-[#155EEF] text-white'
                          : 'bg-[#F2F6FC] text-slate-600 hover:text-[#0A2E6E]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                {focusPostId && onClearFocusPost && (
                  <button
                    type="button"
                    onClick={onClearFocusPost}
                    className="text-xs font-semibold text-[#155EEF] hover:underline"
                  >
                    Ver todas
                  </button>
                )}
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={postSearchQuery}
                  onChange={(e) => setPostSearchQuery(e.target.value)}
                  placeholder="Filtrar publicações por título, autor, @menção ou texto..."
                  className="w-full pl-8 pr-3 py-2 text-xs bg-[#F2F6FC] border border-[#DCE6F5] rounded-lg focus:outline-none focus:bg-white focus:border-[#155EEF]"
                />
              </div>
            </div>

            {canModerate && pendingPosts.length > 0 && (
              <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-amber-950">
                    Publicações de Amigos / Convidados Aguardando Aprovação ({pendingPosts.length})
                  </h3>
                  <span className="text-[11px] font-semibold text-amber-800">
                    Requer aprovação
                  </span>
                </div>
                <div className="space-y-3">
                  {pendingPosts.map((pp) => {
                    const ppImages = pp.imageUrls?.length
                      ? pp.imageUrls
                      : pp.imageUrl
                      ? [pp.imageUrl]
                      : [];
                    return (
                      <div
                        key={pp.id}
                        className="bg-white border border-amber-200 rounded-xl p-3.5 space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div>
                            <span className="font-bold text-[#0A2E6E]">{pp.authorName}</span>
                            {pp.authorLocation && (
                              <span className="text-slate-500"> · {pp.authorLocation}</span>
                            )}
                            {pp.referenceDate && (
                              <span className="ml-2 font-mono text-[11px] text-[#155EEF]">
                                Ref.: {pp.referenceDate}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={processingPendingId === pp.id}
                              onClick={() => void handleApprovePendingPost(pp)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Aprovar e Publicar</span>
                            </button>
                            <button
                              type="button"
                              disabled={processingPendingId === pp.id}
                              onClick={() => void handleRejectPendingPost(pp)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-red-50 text-red-700 text-xs font-semibold hover:bg-red-100 disabled:opacity-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Recusar</span>
                            </button>
                          </div>
                        </div>
                        {pp.title && (
                          <p className="text-sm font-bold text-slate-900">{pp.title}</p>
                        )}
                        <p className="text-xs text-slate-700 whitespace-pre-line">{pp.content}</p>
                        {ppImages.length > 0 && (
                          <PhotoGalleryGrid
                            photos={ppImages}
                            captions={pp.photoCaptions}
                            altPrefix={pp.title || pp.authorName}
                            onPhotoClick={(idx) => {
                              setLightboxImages(ppImages);
                              setLightboxIdx(idx);
                            }}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {!canModerate &&
              pendingPosts.some((pp) => pp.authorUid === currentUser.uid) && (
                <div className="bg-blue-50 border border-[#DCE6F5] rounded-2xl p-4 space-y-2.5">
                  <h3 className="text-xs font-bold text-[#0A2E6E]">
                    As Suas Publicações Aguardando Aprovação (
                    {pendingPosts.filter((pp) => pp.authorUid === currentUser.uid).length})
                  </h3>
                  <div className="space-y-2">
                    {pendingPosts
                      .filter((pp) => pp.authorUid === currentUser.uid)
                      .map((pp) => (
                        <div
                          key={pp.id}
                          className="bg-white border border-[#DCE6F5] rounded-xl p-3 flex items-start justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0 space-y-1">
                            {pp.title && (
                              <p className="font-bold text-slate-900 truncate">{pp.title}</p>
                            )}
                            <p className="text-slate-600 line-clamp-2">{pp.content}</p>
                            <span className="inline-block px-2 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold">
                              Aguardando aprovação
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={processingPendingId === pp.id}
                            onClick={() => void handleRejectPendingPost(pp)}
                            aria-label="Cancelar submissão"
                            className="p-1.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                  </div>
                </div>
              )}

            {filteredPosts.map((post) => {
              const myReact = myReactions[post.id];
              const isExpanded = expandedPostId === post.id;
              const postComments = commentsByPost[post.id] || [];
              const postReactionsList = reactionsByPost[post.id] || [];
              const postImages = getPostImages(post);
              const authorMeta = authorDirectoryByUid.get(post.authorUid);
              const isEditingThisPost = editingPostId === post.id;
              const canEditOrDelete = canModerate || post.authorUid === currentUser.uid;

              return (
                <article
                  key={post.id}
                  className={`bg-white border rounded-2xl overflow-hidden ${
                    focusPostId === post.id
                      ? 'border-[#155EEF] ring-2 ring-[#155EEF]/20'
                      : 'border-[#DCE6F5]'
                  }`}
                >
                  {/* Post Header */}
                  <div className="p-5 pb-3 flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-full bg-[#DCEEFF] border border-[#DCE6F5] text-[#0A2E6E] font-bold text-xs flex items-center justify-center overflow-hidden shrink-0">
                        {authorMeta?.photoUrl ? (
                          <FamilyImage
                            src={authorMeta.photoUrl}
                            alt={post.authorName}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          (post.authorName || 'MF').slice(0, 2).toUpperCase()
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                          <span className="font-bold text-[#0A2E6E] text-sm">
                            {post.authorName || 'Membro'}
                          </span>
                          {authorMeta?.username && (
                            <span className="font-mono text-[11px] text-slate-500">
                              @{authorMeta.username}
                            </span>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[#155EEF]">
                            {ROLE_DISPLAY[post.authorRole] || 'Membro'}
                          </span>
                          {post.authorLocation && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{post.authorLocation}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                            <Clock className="w-3 h-3" />
                            {formatRelativeOrDate(post.createdAt)}
                          </span>
                          {post.referenceDate && (
                            <span className="font-mono text-[11px] font-semibold text-[#155EEF] bg-[#DCEEFF]/70 px-1.5 py-0.5 rounded">
                              Ref.: {post.referenceDate}
                            </span>
                          )}
                        </div>
                        {post.title && !isEditingThisPost && (
                          <h3 className="text-base font-bold text-slate-900 mt-1.5">
                            {post.title}
                          </h3>
                        )}
                      </div>
                    </div>

                    {canEditOrDelete && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (isEditingThisPost) {
                              setEditingPostId(null);
                            } else {
                              setEditingPostId(post.id);
                              setEditPostTitle(post.title || '');
                              setEditPostReferenceDate(post.referenceDate || '');
                              setEditPostContent(post.content || '');
                              setEditPostRelatedToSelf(Boolean(post.relatedToSelf));
                              setEditPostRelatedMemberIds(post.relatedMemberIds || []);
                              setEditPostVisibility(post.visibility || 'family');
                              setEditTagSearch('');
                            }
                          }}
                          aria-label="Editar publicação"
                          title="Editar publicação"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-[#155EEF] hover:bg-blue-50"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeletePost(post)}
                          aria-label="Apagar publicação"
                          title="Apagar publicação"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Post Text or Inline Edit Form */}
                  <div className="px-5 pb-4 space-y-2.5">
                    {isEditingThisPost ? (
                      <div className="space-y-2.5 bg-[#F2F6FC] border border-[#DCE6F5] rounded-xl p-3">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <input
                            type="text"
                            value={editPostTitle}
                            onChange={(e) => setEditPostTitle(e.target.value)}
                            maxLength={160}
                            placeholder="Título (Opcional)"
                            className="sm:col-span-2 px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
                          />
                          <input
                            type="date"
                            value={editPostReferenceDate}
                            onChange={(e) => setEditPostReferenceDate(e.target.value)}
                            aria-label="Data de referência"
                            className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
                          />
                        </div>
                        <textarea
                          rows={3}
                          value={editPostContent}
                          onChange={(e) => setEditPostContent(e.target.value)}
                          maxLength={FIELD_LIMITS.postContent}
                          className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                        />
                        <div className="space-y-2 pt-1">
                          <label className="flex items-center gap-2 text-xs font-semibold text-[#0A2E6E] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editPostRelatedToSelf}
                              onChange={(e) => setEditPostRelatedToSelf(e.target.checked)}
                              className="rounded border-slate-300 text-[#155EEF]"
                            />
                            <span>Sobre mim</span>
                          </label>
                          {members.length > 0 && (
                            <div className="space-y-1.5">
                              <input
                                type="text"
                                value={editTagSearch}
                                onChange={(e) => setEditTagSearch(e.target.value)}
                                placeholder="Adicionar familiar identificado..."
                                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                              />
                              {editPostRelatedMemberIds.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {editPostRelatedMemberIds.map((id) => {
                                    const m = members.find((item) => item.id === id);
                                    if (!m) return null;
                                    return (
                                      <span
                                        key={id}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-[#155EEF]/30 text-[11px] font-semibold text-[#0A2E6E]"
                                      >
                                        <span>{m.fullName}</span>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setEditPostRelatedMemberIds((prev) =>
                                              prev.filter((x) => x !== id)
                                            )
                                          }
                                          className="text-slate-400 hover:text-red-600"
                                        >
                                          <X className="w-3 h-3" />
                                        </button>
                                      </span>
                                    );
                                  })}
                                </div>
                              )}
                              {editTagSearch.trim().length > 0 && (
                                <div className="bg-white border border-slate-200 rounded-lg max-h-32 overflow-y-auto divide-y divide-slate-100">
                                  {members
                                    .filter((m) =>
                                      normalizeText(m.fullName).includes(
                                        normalizeText(editTagSearch)
                                      )
                                    )
                                    .filter((m) => !editPostRelatedMemberIds.includes(m.id))
                                    .slice(0, 5)
                                    .map((m) => (
                                      <button
                                        key={m.id}
                                        type="button"
                                        onClick={() => {
                                          setEditPostRelatedMemberIds((prev) =>
                                            prev.length < 25 ? [...prev, m.id] : prev
                                          );
                                          setEditTagSearch('');
                                        }}
                                        className="w-full text-left px-2.5 py-1.5 text-xs hover:bg-blue-50 flex items-center justify-between"
                                      >
                                        <span className="font-semibold text-[#0A2E6E]">
                                          {m.fullName}
                                        </span>
                                        <span className="text-[10px] text-slate-500">
                                          {m.memberCode}
                                        </span>
                                      </button>
                                    ))}
                                </div>
                              )}
                            </div>
                          )}
                          {isCoreFamilyMember && (
                            <div className="pt-2 border-t border-[#DCE6F5] flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={() => setEditPostVisibility('family')}
                                className={`px-2.5 py-1 rounded-md text-xs border ${
                                  editPostVisibility === 'family'
                                    ? 'bg-[#0A2E6E] text-white border-[#0A2E6E] font-bold'
                                    : 'bg-white text-slate-700 border-slate-200'
                                }`}
                              >
                                Toda a Família
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditPostVisibility('private_mentions')}
                                className={`px-2.5 py-1 rounded-md text-xs border ${
                                  editPostVisibility === 'private_mentions'
                                    ? 'bg-amber-600 text-white border-amber-600 font-bold'
                                    : 'bg-white text-slate-700 border-slate-200'
                                }`}
                              >
                                Privado · Apenas Mencionados (@)
                              </button>
                            </div>
                          )}
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingPostId(null)}
                            className="px-3 py-1.5 text-xs font-semibold text-slate-600 rounded-lg hover:bg-slate-200/70"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            disabled={savingPostEdit}
                            onClick={() => void handleSavePostEdit(post)}
                            className="px-3.5 py-1.5 text-xs font-bold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E] disabled:opacity-60"
                          >
                            {savingPostEdit ? 'A guardar...' : 'Guardar Edição'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {post.visibility === 'private_mentions' && (
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-bold mb-1">
                            <Lock className="w-3 h-3" />
                            <span>Privado · Apenas Membros Mencionados</span>
                          </div>
                        )}
                        {parseChronologicalSlices(post.content || '').some((s) => s.hasExplicitDate) ? (
                          <ChronologicalTextView text={post.content || ''} compact />
                        ) : (
                          <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                            {renderTextWithMentions(post.content || '')}
                          </p>
                        )}
                        {(post.relatedToSelf ||
                          (post.relatedMemberIds && post.relatedMemberIds.length > 0)) && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            <span className="text-[11px] font-semibold text-slate-500">
                              Relacionado a:
                            </span>
                            {post.relatedToSelf && (
                              <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-[11px] font-semibold text-[#0A2E6E]">
                                Sobre {post.authorName}
                              </span>
                            )}
                            {(post.relatedMemberIds || []).map((id, idx) => {
                              const label =
                                members.find((m) => m.id === id)?.fullName ||
                                post.relatedMemberNames?.[idx] ||
                                'Membro';
                              if (onOpenMemberProfile) {
                                return (
                                  <button
                                    key={id}
                                    type="button"
                                    onClick={() => onOpenMemberProfile(id)}
                                    className="px-2 py-0.5 rounded bg-[#F2F6FC] border border-[#DCE6F5] text-[11px] font-bold text-[#0A2E6E] hover:bg-[#155EEF] hover:text-white transition-colors"
                                  >
                                    {label}
                                  </button>
                                );
                              }
                              return (
                                <span
                                  key={id}
                                  className="px-2 py-0.5 rounded bg-[#F2F6FC] border border-[#DCE6F5] text-[11px] font-bold text-[#0A2E6E]"
                                >
                                  {label}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {/* Multi-Photo Gallery (Auto-rotating when multiple photos) */}
                  {postImages.length > 0 && (
                    <div className="px-4 pb-3">
                      <PhotoGalleryGrid
                        photos={postImages}
                        captions={post.photoCaptions}
                        altPrefix={post.title || `Foto partilhada por ${post.authorName}`}
                        onPhotoClick={(idx) => {
                          setLightboxImages(postImages);
                          setLightboxIdx(idx);
                        }}
                      />
                    </div>
                  )}

                  {/* Elder & Admin Governance Bar */}
                  {(canModerate || post.approvedForHome || post.approvedForOfficialDoc) && (
                    <div className="px-5 py-2.5 bg-[#F2F6FC] border-t border-[#DCE6F5] flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-3 text-slate-600">
                        {post.approvedForHome && (
                          <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                            <Eye className="w-3.5 h-3.5" />
                            Visível na Página Principal
                          </span>
                        )}
                        {post.approvedForOfficialDoc && (
                          <span className="inline-flex items-center gap-1 font-semibold text-[#0A2E6E]">
                            <FileCheck2 className="w-3.5 h-3.5 text-[#F4B400]" />
                            No Documento Oficial
                          </span>
                        )}
                      </div>

                      {canModerate && post.visibility !== 'private_mentions' && (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleToggleHomeApproval(post)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold transition-colors ${
                              post.approvedForHome
                                ? 'bg-red-50 text-red-700 hover:bg-red-100'
                                : 'bg-white border border-[#DCE6F5] text-[#0A2E6E] hover:bg-blue-50'
                            }`}
                          >
                            {post.approvedForHome ? (
                              <>
                                <EyeOff className="w-3.5 h-3.5" />
                                <span>Retirar da Página Principal</span>
                              </>
                            ) : (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                <span>Aprovar para Página Principal</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleToggleOfficialApproval(post)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold transition-colors ${
                              post.approvedForOfficialDoc
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-white border border-[#DCE6F5] text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <Award className="w-3.5 h-3.5" />
                            <span>
                              {post.approvedForOfficialDoc
                                ? 'Retirar do Doc. Oficial'
                                : 'Aprovar p/ Doc. Oficial'}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Reactions & Comments Bar */}
                  <div className="px-5 py-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {REACTION_OPTIONS.map((opt) => {
                        const active = myReact?.reactionType === opt.type;
                        const countForType = isExpanded
                          ? postReactionsList.filter((r) => r.reactionType === opt.type).length
                          : 0;
                        return (
                          <button
                            key={opt.type}
                            type="button"
                            onClick={() => void handleToggleReaction(post, opt.type)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors ${
                              active
                                ? 'bg-[#155EEF] text-white border-[#155EEF]'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            <span aria-hidden="true">{opt.icon}</span>
                            <span>{opt.label}</span>
                            {countForType > 0 && (
                              <span className="ml-0.5 font-mono text-[10px] opacity-90">
                                ({countForType})
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-4 text-xs text-slate-600 tabular-nums">
                      <span className="inline-flex items-center gap-1 font-semibold">
                        <ThumbsUp className="w-3.5 h-3.5 text-[#155EEF]" />
                        {post.reactionsCount || 0}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedPostId(isExpanded ? null : post.id)
                        }
                        className="inline-flex items-center gap-1 font-semibold text-[#0A2E6E] hover:underline"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        <span>{post.commentsCount || 0} comentários</span>
                      </button>
                    </div>
                  </div>

                  {/* Animated Comment Preview Rotation when collapsed */}
                  {!isExpanded && postComments.length > 0 && (
                    <div className="px-5 pb-3">
                      <AnimatedCommentTicker
                        comments={postComments.map((c) => ({
                          id: c.id,
                          authorName: c.authorName,
                          authorPhotoUrl: authorDirectoryByUid.get(c.authorUid)?.photoUrl,
                          text: c.text,
                        }))}
                        onOpenComments={() => setExpandedPostId(post.id)}
                      />
                    </div>
                  )}

                  {/* Comments & Reactions Drawer */}
                  {isExpanded && (
                    <div className="px-5 py-4 bg-slate-50 border-t border-slate-200 space-y-3">
                      {postReactionsList.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 pb-2 border-b border-slate-200/80">
                          <span className="font-semibold text-[#0A2E6E]">Reações:</span>
                          {postReactionsList.slice(0, 8).map((r) => {
                            const emoji =
                              REACTION_OPTIONS.find((o) => o.type === r.reactionType)?.icon || '👍';
                            return (
                              <span
                                key={r.id}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200"
                              >
                                <span aria-hidden="true">{emoji}</span>
                                <span>{r.authorName}</span>
                              </span>
                            );
                          })}
                          {postReactionsList.length > 8 && (
                            <span className="text-slate-500">
                              +{postReactionsList.length - 8} mais
                            </span>
                          )}
                        </div>
                      )}

                      <div className="space-y-2 max-h-64 overflow-y-auto">
                        {postComments.map((c) => {
                          const cAuthorMeta = authorDirectoryByUid.get(c.authorUid);
                          return (
                            <div
                              key={c.id}
                              className="bg-white border border-slate-200 rounded-lg p-3 text-xs flex items-start justify-between gap-2.5"
                            >
                              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                <div className="w-7 h-7 rounded-full bg-[#DCEEFF] border border-[#DCE6F5] text-[#0A2E6E] font-bold text-[10px] flex items-center justify-center overflow-hidden shrink-0">
                                  {cAuthorMeta?.photoUrl ? (
                                    <FamilyImage
                                      src={cAuthorMeta.photoUrl}
                                      alt={c.authorName}
                                      referrerPolicy="no-referrer"
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    (c.authorName || 'MF').slice(0, 2).toUpperCase()
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                    <span className="font-bold text-[#0A2E6E]">
                                      {c.authorName || 'Membro'}
                                    </span>
                                    <span className="text-[#155EEF] font-medium">
                                      · {ROLE_DISPLAY[c.authorRole] || 'Membro'}
                                    </span>
                                    <span className="text-slate-400">
                                      · {formatRelativeOrDate(c.createdAt)}
                                    </span>
                                  </div>
                                  <p className="text-slate-700 mt-1 leading-relaxed">
                                    {renderTextWithMentions(c.text || '')}
                                  </p>
                                  {isCoreFamilyMember && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const prefix = `@${c.authorName || 'Membro'} `;
                                        setCommentInputs((prev) => ({
                                          ...prev,
                                          [post.id]: prev[post.id]
                                            ? `${prev[post.id].trimEnd()} ${prefix}`
                                            : prefix,
                                        }));
                                        setActiveCommentPostId(post.id);
                                        commentInputRefs.current[post.id]?.focus();
                                      }}
                                      className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-[#155EEF] hover:underline"
                                    >
                                      <Reply className="w-3 h-3" />
                                      <span>Responder</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                              {(canModerate || c.authorUid === currentUser.uid) && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const nextCount = Math.max(0, (post.commentsCount || 1) - 1);
                                    const isOnline =
                                      (typeof navigator === 'undefined' || navigator.onLine) &&
                                      Boolean(auth.currentUser);
                                    try {
                                      if (!isOnline) {
                                        enqueueOfflineReplay(
                                          {
                                            label: 'Remoção de comentário',
                                            collectionName: `posts/${post.id}/comments`,
                                            docId: c.id,
                                            opType: 'delete',
                                          },
                                          { silentToast: true }
                                        );
                                        enqueueOfflineReplay(
                                          {
                                            label: 'Atualizar contador de comentários',
                                            collectionName: 'posts',
                                            docId: post.id,
                                            opType: 'update',
                                            payload: { commentsCount: nextCount },
                                            timestampFields: ['updatedAt'],
                                          },
                                          { silentToast: true }
                                        );
                                      } else {
                                        const batch = writeBatch(db);
                                        batch.delete(
                                          doc(db, 'posts', post.id, 'comments', c.id)
                                        );
                                        batch.update(doc(db, 'posts', post.id), {
                                          commentsCount: increment(-1),
                                          updatedAt: serverTimestamp(),
                                        });
                                        await fastCommit(
                                          'Remoção de comentário',
                                          `posts/${post.id}/comments/${c.id}`,
                                          batch.commit(),
                                          { silentToast: true }
                                        );
                                      }
                                      setCommentsByPost((prev) => ({
                                        ...prev,
                                        [post.id]: (prev[post.id] || []).filter((item) => item.id !== c.id),
                                      }));
                                      applyOptimisticCollectionCache<SocialPost>('posts', (prev) =>
                                        prev.map((p) => (p.id === post.id ? { ...p, commentsCount: nextCount } : p))
                                      );
                                    } catch (error) {
                                      console.error('Delete comment error:', error);
                                      setPostError(
                                        formatSocialError(error, 'Não foi possível remover o comentário.')
                                      );
                                    }
                                  }}
                                  aria-label="Remover comentário"
                                  className="text-slate-400 hover:text-red-600 shrink-0"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                        {postComments.length === 0 && (
                          <p className="text-xs text-slate-500">
                            {isCoreFamilyMember
                              ? 'Seja o primeiro membro a comentar.'
                              : 'Sem comentários nesta publicação.'}
                          </p>
                        )}
                      </div>

                      {isCoreFamilyMember && (
                      <div className="relative">
                        <div className="flex gap-2">
                          <input
                            ref={(el) => {
                              commentInputRefs.current[post.id] = el;
                            }}
                            type="text"
                            value={commentInputs[post.id] || ''}
                            onFocus={() => setActiveCommentPostId(post.id)}
                            onBlur={() => setTimeout(() => setActiveCommentPostId(null), 180)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                void handleAddComment(post);
                              }
                            }}
                            onChange={(e) => {
                              setCommentInputs((prev) => ({
                                ...prev,
                                [post.id]: e.target.value,
                              }));
                              setActiveCommentPostId(post.id);
                              setCommentCursorPos(e.target.selectionStart);
                            }}
                            onClick={(e) => {
                              setActiveCommentPostId(post.id);
                              setCommentCursorPos(e.currentTarget.selectionStart);
                            }}
                            maxLength={FIELD_LIMITS.commentText}
                            placeholder="Escrever comentário (Enter envia · @Nome identifica membros)..."
                            className="flex-1 px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                          />
                          <button
                            type="button"
                            onClick={() => void handleAddComment(post)}
                            className="px-3.5 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E]"
                          >
                            Comentar
                          </button>
                        </div>

                        {activeCommentMentionTrigger &&
                          activeCommentMentionTrigger.postId === post.id && (
                            <div className="absolute left-0 right-0 bottom-full mb-1 z-30 bg-white border border-[#DCE6F5] rounded-xl shadow-lg max-h-40 overflow-y-auto">
                              {activeCommentMentionTrigger.matches.map((cand) => (
                                <button
                                  key={cand.key}
                                  type="button"
                                  onMouseDown={() => {
                                    const currentText = commentInputs[post.id] || '';
                                    const before = currentText.slice(
                                      0,
                                      activeCommentMentionTrigger.startIdx
                                    );
                                    const after = currentText.slice(
                                      activeCommentMentionTrigger.endIdx
                                    );
                                    const nextText = `${before}@${cand.displayName} ${after}`;
                                    setCommentInputs((prev) => ({
                                      ...prev,
                                      [post.id]: nextText,
                                    }));
                                    setCommentCursorPos(
                                      before.length + cand.displayName.length + 2
                                    );
                                    setActiveCommentPostId(null);
                                  }}
                                  className="w-full text-left px-3 py-2 text-xs hover:bg-blue-50 flex items-center justify-between gap-2 border-b last:border-b-0 border-slate-100"
                                >
                                  <span className="font-bold text-[#0A2E6E] truncate">
                                    @{cand.displayName}
                                  </span>
                                  <span className="text-[11px] text-slate-500 shrink-0">
                                    {cand.subtitle}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                      </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}

            {filteredPosts.length === 0 && (
              <div className="bg-white border border-[#DCE6F5] rounded-2xl p-10 text-center space-y-2">
                <ImageIcon className="w-10 h-10 text-slate-300 mx-auto" />
                <p className="text-sm font-bold text-slate-800">
                  {posts.length === 0
                    ? 'Ainda não há publicações na rede familiar'
                    : 'Nenhuma publicação corresponde aos filtros aplicados'}
                </p>
                <p className="text-xs text-slate-500">
                  {posts.length === 0
                    ? 'Publique fotografias reais (até 15 MB cada) ou uma mensagem ao lado para iniciar a interação.'
                    : 'Limpe os filtros ou experimente outra pesquisa.'}
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* UPGRADED 1-ON-1 MEMBER CHAT TAB WITH ONLINE PRESENCE */}
      {tab === 'chat' && (
        <div className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden grid grid-cols-1 md:grid-cols-12 min-h-[580px]">
          {/* Left Member Contacts & Presence List */}
          <div className="md:col-span-5 lg:col-span-4 border-b md:border-b-0 md:border-r border-[#DCE6F5] flex flex-col">
            <div className="p-4 border-b border-slate-100 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[#0A2E6E] font-bold text-sm">
                  <Users className="w-4 h-4" />
                  <span>Membros Cadastrados</span>
                </div>
                <span className="text-xs font-semibold text-emerald-700 tabular-nums">
                  {onlinePeersCount} online agora
                </span>
              </div>

              <div className="flex items-center p-1 bg-[#F2F6FC] rounded-lg border border-[#DCE6F5]">
                <button
                  type="button"
                  onClick={() => setPresenceFilter('all')}
                  className={`flex-1 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
                    presenceFilter === 'all'
                      ? 'bg-white text-[#0A2E6E] shadow-sm'
                      : 'text-slate-600'
                  }`}
                >
                  Todos ({activeDirectoryPeers.length})
                </button>
                <button
                  type="button"
                  onClick={() => setPresenceFilter('online')}
                  className={`flex-1 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
                    presenceFilter === 'online'
                      ? 'bg-white text-emerald-700 shadow-sm'
                      : 'text-slate-600'
                  }`}
                >
                  Online Agora ({onlinePeersCount})
                </button>
              </div>

              <input
                type="text"
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                placeholder="Procurar por nome, aldeia ou país..."
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex-1 divide-y divide-slate-100 overflow-y-auto max-h-[460px]">
              {otherMembers.map((peer) => {
                const active = selectedPeer?.uid === peer.uid;
                const online = isPeerOnline(peer);
                const conv = conversationByPeerUid.get(peer.uid);

                return (
                  <button
                    key={peer.uid}
                    type="button"
                    onClick={() => setSelectedPeer(peer)}
                    className={`w-full text-left p-3.5 transition-colors flex items-start gap-3 ${
                      active ? 'bg-[#DCEEFF]/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <div className="w-10 h-10 rounded-full bg-[#DCEEFF] border border-[#155EEF]/30 overflow-hidden flex items-center justify-center font-bold text-xs text-[#0A2E6E]">
                        {peer.photoUrl ? (
                          <FamilyImage
                            src={peer.photoUrl}
                            alt={peer.displayName}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          (peer.displayName || 'MF').slice(0, 2).toUpperCase()
                        )}
                      </div>
                      <span
                        title={online ? 'Online agora' : 'Offline'}
                        className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white ${
                          online ? 'bg-emerald-500' : 'bg-slate-300'
                        }`}
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-bold text-sm text-[#0A2E6E] truncate">
                          {peer.displayName || 'Membro'}
                        </p>
                        <span
                          className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${getLineageBadgeClasses(
                            peer.lineageType
                          )}`}
                        >
                          {getLineageShortLabel(peer.lineageType, peer.profileCategory)}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5 truncate">
                        <span>{ROLE_DISPLAY[peer.role] || 'Membro'}</span>
                        <span className="mx-1" aria-hidden="true">·</span>
                        <span>
                          {peer.provinceOrCity || peer.village}
                          {peer.country ? `, ${peer.country}` : ''}
                        </span>
                      </p>
                      {conv && (
                        <p className="text-xs text-slate-600 mt-1 truncate">
                          {conv.lastSenderUid === currentUser.uid ? 'Você: ' : ''}
                          {conv.lastMessage}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}

              {otherMembers.length === 0 && (
                <div className="p-6 text-xs text-slate-500 text-center leading-relaxed">
                  {presenceFilter === 'online'
                    ? 'Nenhum outro membro ativo está online neste momento. Alterne para "Todos" para enviar uma mensagem a qualquer membro cadastrado.'
                    : 'Assim que outros membros forem aprovados pelo Administrador ou Mais Velhos, aparecerão aqui para conversa direta.'}
                </div>
              )}
            </div>
          </div>

          {/* Right Chat Conversation */}
          <div className="md:col-span-7 lg:col-span-8 flex flex-col justify-between bg-[#F2F6FC]/50">
            {!selectedPeer ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                <MessageSquare className="w-10 h-10 text-[#155EEF]/40 mb-3" />
                <p className="text-sm font-bold text-[#0A2E6E]">
                  Selecione um membro cadastrado para conversar
                </p>
                <p className="text-xs text-slate-500 mt-1 max-w-sm">
                  Pode visualizar os membros que estão online agora e conversar em privado com qualquer familiar, amigo ou convidado aprovado.
                </p>
              </div>
            ) : (
              <>
                <div className="px-5 py-3.5 bg-white border-b border-[#DCE6F5] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-full bg-[#DCEEFF] overflow-hidden flex items-center justify-center text-xs font-bold text-[#0A2E6E] shrink-0">
                      {selectedPeer.photoUrl ? (
                        <FamilyImage
                          src={selectedPeer.photoUrl}
                          alt={selectedPeer.displayName}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        (selectedPeer.displayName || 'MF').slice(0, 2).toUpperCase()
                      )}
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-bold text-sm text-[#0A2E6E] truncate">
                        {selectedPeer.displayName || 'Membro'}
                      </h3>
                      <p className="text-xs text-slate-500 truncate">
                        {isPeerOnline(selectedPeer) ? (
                          <span className="text-emerald-700 font-semibold">Online agora</span>
                        ) : (
                          <span>Offline</span>
                        )}
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span>{ROLE_DISPLAY[selectedPeer.role] || 'Membro'}</span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span>
                          {selectedPeer.provinceOrCity || selectedPeer.village}
                          {selectedPeer.country ? `, ${selectedPeer.country}` : ''}
                        </span>
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex-1 p-5 space-y-3 overflow-y-auto max-h-[410px]">
                  {messages.map((m) => {
                    const isMine = m.senderUid === currentUser.uid;
                    return (
                      <div
                        key={m.id}
                        className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[78%] rounded-xl px-4 py-2.5 text-sm space-y-2 ${
                            isMine
                              ? 'bg-[#155EEF] text-white'
                              : 'bg-white border border-[#DCE6F5] text-slate-800'
                          }`}
                        >
                          {m.imageUrl && (
                            <button
                              type="button"
                              onClick={() => {
                                setLightboxImages([m.imageUrl!]);
                                setLightboxIdx(0);
                              }}
                              className="block"
                            >
                              <FamilyImage
                                src={m.imageUrl}
                                alt="Anexo de conversa"
                                referrerPolicy="no-referrer"
                                className="rounded-lg max-h-52 object-cover"
                              />
                            </button>
                          )}
                          <p className="leading-relaxed">{renderTextWithMentions(m.text)}</p>
                        </div>
                      </div>
                    );
                  })}
                  {messages.length === 0 && (
                    <p className="text-center text-xs text-slate-500 pt-10">
                      Inicie uma conversa com {selectedPeer.displayName}.
                    </p>
                  )}
                </div>

                {(chatError || chatFilePreview) && (
                  <div className="px-4 py-2 bg-white border-t border-[#DCE6F5] space-y-2">
                    {chatError && (
                      <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                        {chatError}
                      </div>
                    )}
                    {chatFilePreview && chatFile && (
                      <div className="flex items-center justify-between gap-3 p-2 rounded-lg bg-[#F2F6FC] border border-[#DCE6F5]">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <img
                            src={chatFilePreview}
                            alt="Pré-visualização de foto"
                            className="w-11 h-11 rounded-md object-cover border border-slate-200 shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-[#0A2E6E] truncate">
                              {chatFile.name}
                            </p>
                            <p className="text-[11px] text-slate-500">
                              {(chatFile.size / (1024 * 1024)).toFixed(2)} MB · Pronta a enviar
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setChatFile(null);
                            setChatFilePreview(null);
                          }}
                          aria-label="Remover foto anexada"
                          className="p-1.5 rounded-lg text-slate-500 hover:text-red-600 hover:bg-red-50 shrink-0"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <form
                  onSubmit={handleSendChatMessage}
                  className="p-4 bg-white border-t border-[#DCE6F5] flex items-center gap-2"
                >
                  <label
                    title="Anexar fotografia até 15 MB"
                    className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer shrink-0"
                  >
                    <Paperclip className="w-4 h-4" />
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      onChange={async (e) => {
                        setChatError(null);
                        const raw = e.target.files?.[0];
                        if (!raw) return;
                        if (raw.size > MAX_IMAGE_UPLOAD_BYTES) {
                          setChatError(
                            `A imagem "${raw.name}" excede o limite de 15 MB por fotografia.`
                          );
                          e.target.value = '';
                          return;
                        }
                        try {
                          const buffered = await cloneFileToMemory(raw);
                          setChatFile(buffered);
                          setChatFilePreview(URL.createObjectURL(buffered));
                        } catch {
                          setChatError('Não foi possível ler os dados da imagem.');
                        } finally {
                          e.target.value = '';
                        }
                      }}
                      className="hidden"
                    />
                  </label>
                  <input
                    type="text"
                    value={chatText}
                    onChange={(e) => setChatText(e.target.value)}
                    maxLength={1500}
                    placeholder={
                      chatFile
                        ? `Fotografia selecionada — adicione uma mensagem...`
                        : `Escrever mensagem para ${selectedPeer.displayName}...`
                    }
                    className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                  <button
                    type="submit"
                    disabled={sendingChat}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] disabled:opacity-60 whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{sendingChat ? 'A enviar...' : 'Enviar'}</span>
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
      )}

      {/* Multi-photo Lightbox */}
      {lightboxImages && lightboxImages.length > 0 && (
        <div className="fixed inset-0 z-50 bg-slate-950/90 flex items-center justify-center p-4">
          <button
            type="button"
            onClick={() => setLightboxImages(null)}
            aria-label="Fechar galeria"
            className="absolute top-4 right-4 p-2 rounded-full bg-white/15 text-white hover:bg-white/25"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="max-w-4xl w-full space-y-3">
            <FamilyImage
              src={lightboxImages[lightboxIdx]}
              alt="Fotografia ampliada"
              referrerPolicy="no-referrer"
              className="w-full max-h-[75vh] object-contain rounded-xl bg-black/40"
            />
            {lightboxImages.length > 1 && (
              <div className="flex items-center justify-center gap-2 overflow-x-auto py-1">
                {lightboxImages.map((url, idx) => (
                  <button
                    key={url + idx}
                    type="button"
                    onClick={() => setLightboxIdx(idx)}
                    className={`w-16 h-12 rounded-lg overflow-hidden border-2 shrink-0 ${
                      idx === lightboxIdx ? 'border-[#F4B400]' : 'border-transparent opacity-60'
                    }`}
                  >
                    <FamilyImage
                      src={url}
                      alt={`Miniatura ${idx + 1}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
