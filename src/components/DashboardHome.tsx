import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  ArrowRight,
  BookOpen,
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  FileLock2,
  FileText,
  Globe,
  Heart,
  Landmark,
  Leaf,
  MapPin,
  MessageCircle,
  MessageSquare,
  Pencil,
  Plus,
  Send,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  Contribution,
  Expense,
  FAMILY_ID,
  FamilyEnterprise,
  FamilyEvent,
  FamilyLoan,
  FamilyMember,
  FamilySettings,
  FamilyStory,
  MemberDirectoryEntry,
  NavSection,
  PostComment,
  SocialPost,
  TraditionalRemedy,
  UserAccount,
  UserRole,
} from '../types/family';
import { sanitizeField } from '../lib/antiDuplication';
import { db } from '../lib/firebase';
import { defaultEmblemImg } from '../lib/defaultAssets';
import { AnimatedCommentTicker } from './AnimatedCommentTicker';
import { FamilyImage } from './FamilyImage';
import { HeroCarousel } from './HeroCarousel';
import { PhotoGalleryGrid } from './PhotoGalleryGrid';
import { buildUnifiedHomeFeed, parseChronologicalSlices } from '../lib/chronology';
import { formatAOA } from '../lib/pdfGenerator';
import { computeTreasuryLedger } from '../lib/treasuryUtils';
import { fastCommit } from '../lib/offlineSyncQueue';
import {
  buildPrivacyViewer,
  isEventVisibleToViewer,
  isPostVisibleToViewer,
} from '../lib/privacyFilter';
import { ChronologicalTextView } from './ChronologicalTextView';
import { getLineageShortLabel } from '../lib/lineage';
import {
  buildActivityGrowthWaveSeries,
  buildMemberGrowthWaveSeries,
  buildTreasuryKpiSparklines,
} from '../lib/treasuryChartUtils';
import { ComparativeWaveSparkline } from './TreasuryWaveCharts';
import { buildAlternatingEventSequence } from '../lib/eventShowcase';

interface DashboardHomeProps {
  settings: FamilySettings;
  members: FamilyMember[];
  contributions: Contribution[];
  expenses: Expense[];
  loans?: FamilyLoan[];
  enterprises: FamilyEnterprise[];
  events: FamilyEvent[];
  posts?: SocialPost[];
  stories?: FamilyStory[];
  remedies?: TraditionalRemedy[];
  directory?: MemberDirectoryEntry[];
  currentUser?: UserAccount;
  canEditSettings: boolean;
  isCoreFamilyMember?: boolean;
  pendingApprovalsCount?: number;
  pendingFileRequestsCount?: number;
  onNavigate: (section: NavSection) => void;
  onOpenPost?: (postId: string) => void;
  onPlanFutureEvent?: () => void;
}

const ROLE_DISPLAY: Record<UserRole, string> = {
  super_admin: 'Administrador Geral',
  elder: 'Mais Velho(a)',
  treasurer: 'Tesoureiro(a)',
  secretary: 'Secretário(a)',
  member: 'Membro',
};

function getSeconds(ts: unknown): number {
  if (ts && typeof ts === 'object' && 'seconds' in ts) {
    const sec = (ts as { seconds?: unknown }).seconds;
    if (typeof sec === 'number') return sec;
  }
  return 0;
}

function formatPostDate(ts: unknown): string {
  const sec = getSeconds(ts);
  if (!sec) return 'Agora';
  try {
    return new Date(sec * 1000).toLocaleDateString('pt-PT', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return 'Recente';
  }
}

export const DashboardHome: React.FC<DashboardHomeProps> = ({
  settings,
  members,
  contributions,
  expenses,
  loans = [],
  enterprises,
  events,
  posts = [],
  stories = [],
  remedies = [],
  directory = [],
  currentUser,
  canEditSettings,
  isCoreFamilyMember = true,
  pendingApprovalsCount = 0,
  pendingFileRequestsCount = 0,
  onNavigate,
  onOpenPost,
  onPlanFutureEvent,
}) => {
  const angolaCount = members.filter((m) => m.residesInAngola).length;
  const diasporaCount = members.length - angolaCount;
  const treasuryLedger = useMemo(
    () => computeTreasuryLedger(contributions, expenses, loans),
    [contributions, expenses, loans]
  );
  const confirmedIn = treasuryLedger.totalRevenueWithInterestAOA;
  const totalOut = treasuryLedger.totalEffectiveExpensesWithInterestAOA;
  const treasuryBalance = treasuryLedger.balanceAOA;
  const activeEnterprises = enterprises.filter((e) => e.status === 'active').length;
  const uniqueCountries = useMemo(
    () => new Set(members.map((m) => (m.country || '').trim()).filter(Boolean)).size,
    [members]
  );

  const memberWaveSeries = useMemo(
    () => buildMemberGrowthWaveSeries(members),
    [members]
  );
  const treasuryWaveSeries = useMemo(
    () => buildTreasuryKpiSparklines(contributions, expenses, loans, enterprises),
    [contributions, expenses, loans, enterprises]
  );
  const activityWaveSeries = useMemo(
    () => buildActivityGrowthWaveSeries(enterprises, events),
    [enterprises, events]
  );

  // Feed interactive state
  const [userReactions, setUserReactions] = useState<Record<string, boolean>>({});
  const [togglingReactionId, setTogglingReactionId] = useState<string | null>(null);
  const [expandedPostId, setExpandedPostId] = useState<string | null>(null);
  const [expandedComments, setExpandedComments] = useState<PostComment[]>([]);
  const [previewCommentsByPost, setPreviewCommentsByPost] = useState<Record<string, PostComment[]>>({});
  const [commentText, setCommentText] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [lightboxImages, setLightboxImages] = useState<string[] | null>(null);
  const [lightboxIdx, setLightboxIdx] = useState(0);

  const privacyViewer = useMemo(
    () => buildPrivacyViewer(currentUser, members),
    [currentUser, members]
  );

  const visiblePosts = useMemo(
    () => posts.filter((p) => isPostVisibleToViewer(p, privacyViewer)),
    [posts, privacyViewer]
  );

  const [feedKindFilter, setFeedKindFilter] = useState<'all' | 'post' | 'event' | 'story' | 'remedy'>('all');

  const sortedPosts = useMemo(() => {
    return [...visiblePosts].sort(
      (a, b) => getSeconds(b.createdAt) - getSeconds(a.createdAt)
    );
  }, [visiblePosts]);

  const feedVisibleEvents = useMemo(
    () =>
      events.filter(
        (ev) => ev.eventStatus !== 'cancelled' && isEventVisibleToViewer(ev, privacyViewer)
      ),
    [events, privacyViewer]
  );

  const feedVisibleStories = useMemo(
    () => (isCoreFamilyMember ? stories : []),
    [stories, isCoreFamilyMember]
  );

  const feedVisibleRemedies = useMemo(
    () => (isCoreFamilyMember ? remedies : []),
    [remedies, isCoreFamilyMember]
  );

  const unifiedFeed = useMemo(
    () =>
      buildUnifiedHomeFeed({
        posts: visiblePosts,
        events: feedVisibleEvents,
        stories: feedVisibleStories,
        remedies: feedVisibleRemedies,
      }),
    [visiblePosts, feedVisibleEvents, feedVisibleStories, feedVisibleRemedies]
  );

  const filteredUnifiedFeed = useMemo(
    () =>
      feedKindFilter === 'all'
        ? unifiedFeed
        : unifiedFeed.filter((entry) => entry.kind === feedKindFilter),
    [unifiedFeed, feedKindFilter]
  );

  const directoryByUid = useMemo(() => {
    const map = new Map<string, { photoUrl?: string; username?: string }>();
    for (const d of directory) {
      map.set(d.uid, {
        ...(d.photoUrl ? { photoUrl: d.photoUrl } : {}),
        ...(d.username ? { username: d.username } : {}),
      });
    }
    if (currentUser) {
      map.set(currentUser.uid, {
        ...(currentUser.photoUrl ? { photoUrl: currentUser.photoUrl } : {}),
        ...(currentUser.username ? { username: currentUser.username } : {}),
      });
    }
    return map;
  }, [directory, currentUser]);

  // Alternating Member Showcase (Names + Profile Photos) for "Nossa Família"
  const familyShowcaseMembers = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        fullName: string;
        username?: string;
        photoUrl?: string;
        familyName: string;
        village: string;
        generationLabel: string;
        lineageLabel: string;
      }
    >();

    for (const m of members) {
      const norm = m.normalizedName || (m.fullName || '').toLowerCase();
      map.set(norm, {
        key: `mem_${m.id}`,
        fullName: m.fullName,
        ...(m.username ? { username: m.username } : {}),
        ...(m.photoUrl ? { photoUrl: m.photoUrl } : {}),
        familyName: m.familyName || settings.familyName,
        village: m.originVillage || settings.village,
        generationLabel: `${m.generation}ª Geração`,
        lineageLabel: getLineageShortLabel(m.lineageType),
      });
    }

    for (const d of directory) {
      const norm = (d.displayName || '').trim().toLowerCase();
      if (!norm) continue;
      const existing = map.get(norm);
      if (existing) {
        if (!existing.photoUrl && d.photoUrl) existing.photoUrl = d.photoUrl;
        if (!existing.username && d.username) existing.username = d.username;
      } else {
        map.set(norm, {
          key: `dir_${d.uid}`,
          fullName: d.displayName,
          ...(d.username ? { username: d.username } : {}),
          ...(d.photoUrl ? { photoUrl: d.photoUrl } : {}),
          familyName: d.familyName || settings.familyName,
          village: d.village || settings.village,
          generationLabel: d.lineageType === 'neto_geracao' ? '3ª Geração' : 'Família',
          lineageLabel: getLineageShortLabel(d.lineageType, d.profileCategory),
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      const aHasPhoto = a.photoUrl ? 0 : 1;
      const bHasPhoto = b.photoUrl ? 0 : 1;
      if (aHasPhoto !== bHasPhoto) return aHasPhoto - bHasPhoto;
      return (a.fullName || '').localeCompare(b.fullName || '');
    });
  }, [members, directory, settings.familyName, settings.village]);

  const [showcaseIdx, setShowcaseIdx] = useState(0);

  useEffect(() => {
    if (familyShowcaseMembers.length <= 1) {
      setShowcaseIdx(0);
      return;
    }
    const timer = window.setInterval(() => {
      setShowcaseIdx((prev) => (prev + 1) % familyShowcaseMembers.length);
    }, 3600);
    return () => window.clearInterval(timer);
  }, [familyShowcaseMembers.length]);

  const activeShowcaseMember =
    familyShowcaseMembers.length > 0
      ? familyShowcaseMembers[showcaseIdx % familyShowcaseMembers.length]
      : null;

  // Alternating Institutional Block: Informações da Família <-> Nossa Missão
  const [infoSlide, setInfoSlide] = useState<'info' | 'mission'>('info');
  const [infoPaused, setInfoPaused] = useState(false);

  useEffect(() => {
    if (infoPaused) return;
    const timer = window.setInterval(() => {
      setInfoSlide((prev) => (prev === 'info' ? 'mission' : 'info'));
    }, 5500);
    return () => window.clearInterval(timer);
  }, [infoPaused]);

  // Visible Future & Past Events for alternating "Nossos Eventos" showcase
  const { plannedFutureEvents, pastVisibleEvents } = useMemo(() => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const visible = events.filter((ev) => isEventVisibleToViewer(ev, privacyViewer));
    const future: FamilyEvent[] = [];
    const past: FamilyEvent[] = [];

    for (const ev of visible) {
      if (ev.eventStatus === 'cancelled') continue;
      const isFuture =
        ev.eventStatus === 'planned' || (!ev.isHistorical && ev.date >= todayIso);
      if (isFuture) {
        future.push(ev);
      } else {
        past.push(ev);
      }
    }

    future.sort((a, b) => a.date.localeCompare(b.date));
    past.sort((a, b) => b.date.localeCompare(a.date));
    return { plannedFutureEvents: future, pastVisibleEvents: past };
  }, [events, privacyViewer]);

  const alternatingEventsSequence = useMemo(
    () => buildAlternatingEventSequence(plannedFutureEvents, pastVisibleEvents),
    [plannedFutureEvents, pastVisibleEvents]
  );

  const [eventShowcaseIdx, setEventShowcaseIdx] = useState(0);
  const [eventShowcasePaused, setEventShowcasePaused] = useState(false);

  useEffect(() => {
    if (alternatingEventsSequence.length <= 1) {
      setEventShowcaseIdx(0);
      return;
    }
    if (eventShowcasePaused) return;
    const timer = window.setInterval(() => {
      setEventShowcaseIdx((prev) => (prev + 1) % alternatingEventsSequence.length);
    }, 4200);
    return () => window.clearInterval(timer);
  }, [alternatingEventsSequence.length, eventShowcasePaused]);

  const activeEventShowcase =
    alternatingEventsSequence.length > 0
      ? alternatingEventsSequence[eventShowcaseIdx % alternatingEventsSequence.length]
      : null;

  // Check current user's reaction state on visible feed posts
  useEffect(() => {
    if (!currentUser?.uid || sortedPosts.length === 0) return;
    let cancelled = false;
    async function loadMyReactions() {
      const checks = await Promise.all(
        sortedPosts.slice(0, 30).map(async (p) => {
          try {
            const snap = await getDoc(
              doc(db, 'posts', p.id, 'reactions', currentUser!.uid)
            );
            return [p.id, snap.exists()] as const;
          } catch {
            return [p.id, false] as const;
          }
        })
      );
      if (!cancelled) {
        const next: Record<string, boolean> = {};
        for (const [id, reacted] of checks) {
          if (reacted) next[id] = true;
        }
        setUserReactions(next);
      }
    }
    void loadMyReactions();
    return () => {
      cancelled = true;
    };
  }, [currentUser?.uid, sortedPosts]);

  // Preload comments for feed posts so multiple comments alternate automatically
  useEffect(() => {
    const withComments = sortedPosts
      .slice(0, 20)
      .filter((p) => (p.commentsCount || 0) > 0);
    if (withComments.length === 0) return;

    let cancelled = false;
    void Promise.all(
      withComments.map(async (p) => {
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
            .sort((a, b) => getSeconds(a.createdAt) - getSeconds(b.createdAt));
          setPreviewCommentsByPost((prev) => ({ ...prev, [p.id]: list }));
        } catch {
          // Ignore offline transient read errors
        }
      })
    );
    return () => {
      cancelled = true;
    };
  }, [sortedPosts]);

  // Live comments subscription for expanded feed post
  useEffect(() => {
    if (!expandedPostId) {
      setExpandedComments([]);
      return;
    }
    const q = query(
      collection(db, 'posts', expandedPostId, 'comments'),
      where('familyId', '==', FAMILY_ID),
      limit(100)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<PostComment, 'id'>),
          }))
          .sort((a, b) => getSeconds(a.createdAt) - getSeconds(b.createdAt));
        setExpandedComments(list);
        setPreviewCommentsByPost((prev) => ({ ...prev, [expandedPostId]: list }));
      },
      (err) => {
        console.warn('home post comments snapshot warning:', err.message);
      }
    );
    return () => unsub();
  }, [expandedPostId]);

  const handleToggleReaction = async (post: SocialPost) => {
    if (!currentUser || togglingReactionId) return;
    setTogglingReactionId(post.id);
    const alreadyReacted = Boolean(userReactions[post.id]);
    try {
      const batch = writeBatch(db);
      const reactionRef = doc(db, 'posts', post.id, 'reactions', currentUser.uid);
      const postRef = doc(db, 'posts', post.id);
      if (alreadyReacted) {
        batch.delete(reactionRef);
        batch.update(postRef, {
          reactionsCount:
            (post.reactionsCount || 0) > 0 ? increment(-1) : 0,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(reactionRef, {
          familyId: FAMILY_ID,
          postId: post.id,
          uid: currentUser.uid,
          authorName: currentUser.displayName,
          reactionType: 'love',
          createdAt: serverTimestamp(),
        });
        batch.update(postRef, {
          reactionsCount: increment(1),
          updatedAt: serverTimestamp(),
        });
      }
      await fastCommit('Reação na publicação', `posts/${post.id}`, batch.commit(), {
        silentToast: true,
      });
      setUserReactions((prev) => ({
        ...prev,
        [post.id]: !alreadyReacted,
      }));
    } catch {
      // Offline queued or transient error ignored cleanly
    } finally {
      setTogglingReactionId(null);
    }
  };

  const handleSubmitFeedComment = async (e: React.FormEvent, post: SocialPost) => {
    e.preventDefault();
    if (!currentUser || !commentText.trim() || submittingComment) return;
    const cleanText = sanitizeField(commentText, 800);
    if (!cleanText) return;
    setSubmittingComment(true);
    try {
      const commentRef = doc(collection(db, 'posts', post.id, 'comments'));
      const postRef = doc(db, 'posts', post.id);
      const batch = writeBatch(db);
      batch.set(commentRef, {
        familyId: FAMILY_ID,
        postId: post.id,
        authorUid: currentUser.uid,
        authorName: currentUser.displayName,
        authorRole: currentUser.role,
        text: cleanText,
        mentionedNames: [],
        mentionedMemberIds: [],
        mentionedUids: [],
        approvedForHome: false,
        createdAt: serverTimestamp(),
      });
      batch.update(postRef, {
        commentsCount: increment(1),
        updatedAt: serverTimestamp(),
      });
      await fastCommit('Novo comentário', `posts/${post.id}/comments`, batch.commit());
      setCommentText('');
    } finally {
      setSubmittingComment(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Pending Member Approval Alert for Admin & Elders */}
      {pendingApprovalsCount > 0 && (
        <div className="bg-[#FFF8E6] border border-[#F4B400]/50 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#F4B400] text-[#0A2E6E] flex items-center justify-center shrink-0">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#0A2E6E]">
                {pendingApprovalsCount}{' '}
                {pendingApprovalsCount === 1
                  ? 'novo cadastro aguarda aprovação'
                  : 'novos cadastros aguardam aprovação'}
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Como Administrador ou Mais Velho da Família, pode validar a linhagem e aprovar ou recusar o acesso.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('definicoes')}
            className="px-4 py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] transition-colors whitespace-nowrap shrink-0"
          >
            Rever Cadastros Pendentes
          </button>
        </div>
      )}

      {/* Pending File Download Release Alert for Admin & Elders */}
      {pendingFileRequestsCount > 0 && (
        <div className="bg-[#DCEEFF]/70 border border-[#155EEF]/30 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#155EEF] text-white flex items-center justify-center shrink-0">
              <FileLock2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#0A2E6E]">
                {pendingFileRequestsCount}{' '}
                {pendingFileRequestsCount === 1
                  ? 'pedido de liberação de ficheiro protegido'
                  : 'pedidos de liberação de ficheiro protegido'}
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Familiares solicitaram autorização (ex.: festa ou cerimónia) para descarregar o dossiê da família.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('documentos')}
            className="px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] transition-colors whitespace-nowrap shrink-0"
          >
            Gerir Liberações
          </button>
        </div>
      )}

      {/* Main Split: Hero Banner + Right Family Information Cards */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        {/* Left Animated Hero Banner */}
        <HeroCarousel settings={settings} variant="dashboard" className="xl:col-span-8">
          <h1 className="text-2xl sm:text-4xl font-extrabold text-white tracking-tight leading-tight text-balance">
            Família {settings.familyName}
            <br />
            Aldeia {settings.village}
          </h1>
          <p className="mt-3 text-sm sm:text-lg italic font-medium text-blue-100 leading-relaxed">
            {settings.motto}
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('redesocial')}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#F4B400] text-[#0A2E6E] text-sm font-extrabold hover:bg-[#E0A300] transition-colors whitespace-nowrap"
            >
              <span>Abrir Rede Social</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            {isCoreFamilyMember && (
              <button
                type="button"
                onClick={() => onNavigate('membros')}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white/15 text-white border border-white/25 text-sm font-semibold hover:bg-white/25 transition-colors whitespace-nowrap"
              >
                <span>Membros & Árvore</span>
              </button>
            )}
          </div>
        </HeroCarousel>

        {/* Right Institutional Info & Mission — Single Compact Animated Alternating Card */}
        <div
          className="xl:col-span-4 flex flex-col"
          onMouseEnter={() => setInfoPaused(true)}
          onMouseLeave={() => setInfoPaused(false)}
        >
          <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 flex-1 flex flex-col justify-between relative overflow-hidden min-h-[210px]">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-full overflow-hidden border border-[#F4B400] bg-white shrink-0">
                  <FamilyImage
                    src={settings.logoImageUrl || defaultEmblemImg}
                    fallbackSrc={defaultEmblemImg}
                    alt={`Logótipo Família ${settings.familyName}`}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="min-w-0">
                  <h2
                    key={`title_${infoSlide}`}
                    className="animate-family-swap text-base font-bold text-[#0A2E6E] truncate"
                  >
                    {infoSlide === 'info' ? 'Informações da Família' : 'Nossa Missão'}
                  </h2>
                  <p className="text-[10.5px] font-medium text-slate-500 truncate">
                    {infoSlide === 'info'
                      ? 'Identidade & origem institucional'
                      : 'Propósito & valores comuns'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {canEditSettings && (
                  <button
                    type="button"
                    onClick={() => onNavigate('definicoes')}
                    aria-label="Editar informações da família"
                    className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#155EEF] transition-colors shrink-0"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 grid items-center">
              <div
                aria-hidden={infoSlide !== 'info'}
                className={`col-start-1 row-start-1 transition-all duration-500 ease-out ${
                  infoSlide === 'info'
                    ? 'opacity-100 translate-y-0'
                    : 'opacity-0 translate-y-1.5 pointer-events-none select-none'
                }`}
              >
                <dl className="space-y-2.5 text-sm">
                  <div className="flex items-center justify-between py-1 border-b border-slate-100 gap-2">
                    <dt className="text-slate-500">Nome da Família</dt>
                    <dd className="font-semibold text-slate-900 text-right">{settings.familyName}</dd>
                  </div>
                  <div className="flex items-center justify-between py-1 border-b border-slate-100 gap-2">
                    <dt className="text-slate-500">Aldeia</dt>
                    <dd className="font-semibold text-slate-900 text-right">{settings.village}</dd>
                  </div>
                  <div className="flex items-center justify-between py-1 border-b border-slate-100 gap-2">
                    <dt className="text-slate-500">Região</dt>
                    <dd className="font-semibold text-slate-900 text-right">{settings.region}</dd>
                  </div>
                  <div className="flex items-center justify-between py-1 gap-2">
                    <dt className="text-slate-500">País</dt>
                    <dd className="font-semibold text-slate-900 text-right">{settings.country}</dd>
                  </div>
                </dl>
              </div>
              <div
                aria-hidden={infoSlide !== 'mission'}
                className={`col-start-1 row-start-1 transition-all duration-500 ease-out ${
                  infoSlide === 'mission'
                    ? 'opacity-100 translate-y-0'
                    : 'opacity-0 -translate-y-1.5 pointer-events-none select-none'
                }`}
              >
                <div className="rounded-xl bg-[#F8FAFF] border border-[#DCE6F5] p-4 space-y-2">
                  <p className="text-sm text-slate-700 leading-relaxed">{settings.mission}</p>
                  {settings.motto && (
                    <p className="text-xs font-semibold text-[#155EEF] italic">
                      “{settings.motto}”
                    </p>
                  )}
                </div>
              </div>
            </div>

            <div className="mt-4 pt-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5" role="tablist" aria-label="Alternar informações da família e missão">
                <button
                  type="button"
                  role="tab"
                  aria-selected={infoSlide === 'info'}
                  onClick={() => setInfoSlide('info')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors ${
                    infoSlide === 'info'
                      ? 'bg-[#0A2E6E] text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  Informações
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={infoSlide === 'mission'}
                  onClick={() => setInfoSlide('mission')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors ${
                    infoSlide === 'mission'
                      ? 'bg-[#0A2E6E] text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  Missão
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  className={`h-1.5 rounded-full transition-all duration-300 ${
                    infoSlide === 'info' ? 'w-5 bg-[#155EEF]' : 'w-1.5 bg-slate-300'
                  }`}
                />
                <span
                  className={`h-1.5 rounded-full transition-all duration-300 ${
                    infoSlide === 'mission' ? 'w-5 bg-[#F4B400]' : 'w-1.5 bg-slate-300'
                  }`}
                />
              </div>
            </div>
            <div className="absolute inset-x-0 bottom-0 h-1.5 bg-gradient-to-r from-[#0A2E6E] via-[#F4B400] to-[#155EEF]" />
          </div>
        </div>
      </div>

      {/* Live Family KPI Summary Strip (Core Family Members Only) */}
      {isCoreFamilyMember && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
          {/* Consolidated Card: Membros Registados + Presença Global + Empresas & Eventos (Wave Chart as Background) */}
          <div className="lg:col-span-8 relative bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden flex flex-col justify-between shadow-xs hover:shadow-md transition-shadow">
            {/* Full-bleed transparent comparative wave chart behind metrics */}
            <div
              aria-hidden="true"
              className="absolute inset-0 pointer-events-none opacity-90"
            >
              <ComparativeWaveSparkline
                series={[
                  { label: 'Membros', values: memberWaveSeries.total, color: '#155EEF' },
                  { label: 'Países', values: memberWaveSeries.countries, color: '#059669' },
                  { label: 'Empresas', values: activityWaveSeries.enterprises, color: '#D97706', dashed: true },
                  { label: 'Eventos', values: activityWaveSeries.events, color: '#7C3AED' },
                ]}
                height={148}
                fillContainer
                showLegend={false}
                ariaLabel="Fundo comparativo: Membros Registados, Presença Global, Empresas e Eventos"
              />
            </div>

            <div className="relative z-10 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-extrabold uppercase tracking-wide text-[#0A2E6E] [text-shadow:0_1px_4px_rgba(255,255,255,0.95)]">
                  Panorama da Família
                </h3>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] font-bold bg-transparent px-2 py-0.5 rounded-md border border-slate-300/75 [text-shadow:0_1px_3px_rgba(255,255,255,0.95)]">
                  <span className="inline-flex items-center gap-1 text-[#155EEF]">
                    <span className="w-2 h-2 rounded-full bg-[#155EEF]" />
                    Membros
                  </span>
                  <span className="inline-flex items-center gap-1 text-emerald-700">
                    <span className="w-2 h-2 rounded-full bg-[#059669]" />
                    Países
                  </span>
                  <span className="inline-flex items-center gap-1 text-amber-700">
                    <span className="w-2 h-2 rounded-full bg-[#D97706]" />
                    Empresas
                  </span>
                  <span className="inline-flex items-center gap-1 text-purple-700">
                    <span className="w-2 h-2 rounded-full bg-[#7C3AED]" />
                    Eventos
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {/* 1. Membros Registados — Transparente com borda Azul Real */}
                <div className="rounded-xl border border-blue-400/75 hover:border-blue-500 bg-transparent px-3 py-2 flex flex-col justify-between transition-colors [text-shadow:0_1px_4px_rgba(255,255,255,0.95)]">
                  <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-[#155EEF]">
                    <span>Membros Registados</span>
                    <Users className="w-3.5 h-3.5 text-[#155EEF] shrink-0" />
                  </div>
                  <p className="mt-0.5 text-xl font-extrabold text-[#0A2E6E] tabular-nums">
                    {members.length}
                  </p>
                  <p className="text-[10.5px] font-semibold text-blue-950/90 tabular-nums truncate">
                    {angolaCount} Angola · {diasporaCount} Diáspora
                  </p>
                </div>

                {/* 2. Presença Global — Transparente com borda Verde Esmeralda */}
                <div className="rounded-xl border border-emerald-400/75 hover:border-emerald-500 bg-transparent px-3 py-2 flex flex-col justify-between transition-colors [text-shadow:0_1px_4px_rgba(255,255,255,0.95)]">
                  <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-emerald-700">
                    <span>Presença Global</span>
                    <Globe className="w-3.5 h-3.5 text-[#059669] shrink-0" />
                  </div>
                  <p className="mt-0.5 text-xl font-extrabold text-emerald-950 tabular-nums">
                    {uniqueCountries} {uniqueCountries === 1 ? 'País' : 'Países'}
                  </p>
                  <p className="text-[10.5px] font-semibold text-emerald-950/90 truncate">
                    Angola & Comunidade Exterior
                  </p>
                </div>

                {/* 3. Empresas & Eventos — Transparente com borda Roxo Violeta */}
                <div className="rounded-xl border border-purple-400/75 hover:border-purple-500 bg-transparent px-3 py-2 flex flex-col justify-between transition-colors [text-shadow:0_1px_4px_rgba(255,255,255,0.95)]">
                  <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-purple-700">
                    <span>Empresas & Eventos</span>
                    <Building2 className="w-3.5 h-3.5 text-[#7C3AED] shrink-0" />
                  </div>
                  <div className="mt-0.5 flex items-baseline gap-2 flex-wrap">
                    <span className="text-xl font-extrabold text-amber-700 tabular-nums">
                      {activeEnterprises}
                    </span>
                    <span className="text-[11px] font-bold text-amber-800">
                      {activeEnterprises === 1 ? 'emp.' : 'emps.'}
                    </span>
                    <span className="text-slate-500">·</span>
                    <span className="text-xl font-extrabold text-purple-950 tabular-nums">
                      {events.length}
                    </span>
                    <span className="text-[11px] font-bold text-purple-700">
                      {events.length === 1 ? 'ev.' : 'evs.'}
                    </span>
                  </div>
                  <p className="text-[10.5px] font-semibold text-purple-950/90 truncate">
                    Iniciativas & registos históricos
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Standalone Financial KPI Card: Saldo Caixa Familiar (Wave Chart as Background) */}
          <div className="lg:col-span-4 relative bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden flex flex-col justify-between shadow-xs hover:shadow-md transition-shadow">
            {!(currentUser?.treasuryAccessRevoked && currentUser.role !== 'super_admin') && (
              <div
                aria-hidden="true"
                className="absolute inset-0 pointer-events-none opacity-90"
              >
                <ComparativeWaveSparkline
                  series={[
                    { label: 'Saldo', values: treasuryWaveSeries.balance, color: '#0099EE' },
                    { label: 'Entradas', values: treasuryWaveSeries.totalIn, color: '#00B871' },
                    { label: 'Despesas', values: treasuryWaveSeries.totalOut, color: '#E11D48' },
                  ]}
                  height={148}
                  fillContainer
                  showLegend={false}
                  ariaLabel="Fundo comparativo financeiro: Saldo, Entradas e Despesas"
                />
              </div>
            )}

            <div className="relative z-10 p-3.5 h-full flex flex-col justify-between gap-2 [text-shadow:0_1px_4px_rgba(255,255,255,0.95)]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wide text-[#0A2E6E]">
                  Saldo Caixa Familiar
                </span>
                <Landmark className="w-4 h-4 text-[#0099EE] shrink-0" />
              </div>
              {currentUser?.treasuryAccessRevoked && currentUser.role !== 'super_admin' ? (
                <div className="bg-amber-50/90 border border-amber-200 rounded-xl p-2.5 [text-shadow:none]">
                  <p className="text-sm font-bold text-amber-800">
                    Visualização Revogada
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-600">
                    Restaurada ao retomar contribuições na Caixa.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <p className="text-2xl font-extrabold text-[#0A2E6E] tabular-nums break-words">
                    {formatAOA(treasuryBalance)}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-bold bg-transparent px-2 py-0.5 rounded-md border border-slate-300/75 w-fit tabular-nums">
                    <span className="text-emerald-700">
                      Entr.: {formatAOA(confirmedIn)}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-rose-600">
                      Gastos: {formatAOA(totalOut)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 2 Focused Cards on Início: Nossa Família (Alternating Names & Photos) + Nossos Eventos (Planned Future Events) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Card 1: Nossa Família with Smooth Alternating Showcase */}
        <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-[#DCEEFF] text-[#0A2E6E] flex items-center justify-center shrink-0">
                <Users className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-[#0A2E6E] text-base">Nossa Família</h3>
                <p className="text-xs text-slate-500 tabular-nums">
                  {familyShowcaseMembers.length}{' '}
                  {familyShowcaseMembers.length === 1 ? 'familiar registado' : 'familiares registados'}
                </p>
              </div>
            </div>

            {familyShowcaseMembers.length > 1 && (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setShowcaseIdx(
                      (prev) =>
                        (prev - 1 + familyShowcaseMembers.length) %
                        familyShowcaseMembers.length
                    )
                  }
                  aria-label="Familiar anterior"
                  className="p-1.5 rounded-lg border border-[#DCE6F5] text-[#0A2E6E] hover:bg-[#F2F6FC] transition-colors"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setShowcaseIdx((prev) => (prev + 1) % familyShowcaseMembers.length)
                  }
                  aria-label="Próximo familiar"
                  className="p-1.5 rounded-lg border border-[#DCE6F5] text-[#0A2E6E] hover:bg-[#F2F6FC] transition-colors"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {activeShowcaseMember ? (
            <div
              key={activeShowcaseMember.key}
              className="animate-family-swap p-3.5 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] flex items-center gap-3.5"
            >
              <div className="w-14 h-14 rounded-full bg-white border-2 border-[#F4B400] overflow-hidden flex items-center justify-center font-bold text-sm text-[#0A2E6E] shrink-0">
                {activeShowcaseMember.photoUrl ? (
                  <FamilyImage
                    src={activeShowcaseMember.photoUrl}
                    alt={activeShowcaseMember.fullName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  activeShowcaseMember.fullName.slice(0, 2).toUpperCase()
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="text-sm font-bold text-[#0A2E6E] truncate">
                    {activeShowcaseMember.fullName}
                  </p>
                  {activeShowcaseMember.username && (
                    <span className="text-[11px] font-mono text-[#155EEF]">
                      @{activeShowcaseMember.username}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 truncate mt-0.5">
                  Família {activeShowcaseMember.familyName} · Aldeia {activeShowcaseMember.village}
                </p>
                <p className="text-[11px] font-semibold text-[#155EEF] mt-0.5">
                  {activeShowcaseMember.generationLabel} · {activeShowcaseMember.lineageLabel}
                </p>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] text-xs text-slate-600">
              {isCoreFamilyMember
                ? 'Cadastre membros da família para os ver em destaque rotativo com foto e nome.'
                : `Conheça as raízes e a comunidade da Família ${settings.familyName}.`}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            {familyShowcaseMembers.length > 1 ? (
              <span className="text-[11px] text-slate-500 tabular-nums">
                {(showcaseIdx % familyShowcaseMembers.length) + 1} de {familyShowcaseMembers.length}
              </span>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => onNavigate(isCoreFamilyMember ? 'membros' : 'familia')}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-[#155EEF] hover:text-[#0A2E6E] transition-colors"
            >
              <span>{isCoreFamilyMember ? 'Abrir Membros & Árvore' : 'Ver Nossa Família'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Card 2: Nossos Eventos (Smooth Alternating Showcase: 2–4 Past Events -> 1 Future Event) */}
        <div
          className="bg-white border border-[#DCE6F5] rounded-2xl p-5 flex flex-col justify-between gap-4"
          onMouseEnter={() => setEventShowcasePaused(true)}
          onMouseLeave={() => setEventShowcasePaused(false)}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                <Calendar className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="font-bold text-[#0A2E6E] text-base">Nossos Eventos</h3>
                <p className="text-xs text-slate-500 tabular-nums truncate">
                  {pastVisibleEvents.length} {pastVisibleEvents.length === 1 ? 'passado' : 'passados'} ·{' '}
                  {plannedFutureEvents.length} {plannedFutureEvents.length === 1 ? 'futuro' : 'futuros'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {alternatingEventsSequence.length > 1 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      setEventShowcaseIdx(
                        (prev) =>
                          (prev - 1 + alternatingEventsSequence.length) %
                          alternatingEventsSequence.length
                      )
                    }
                    aria-label="Evento anterior"
                    className="p-1.5 rounded-lg border border-[#DCE6F5] text-[#0A2E6E] hover:bg-[#F2F6FC] transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setEventShowcaseIdx((prev) => (prev + 1) % alternatingEventsSequence.length)
                    }
                    aria-label="Próximo evento"
                    className="p-1.5 rounded-lg border border-[#DCE6F5] text-[#0A2E6E] hover:bg-[#F2F6FC] transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
              {isCoreFamilyMember && (
                <button
                  type="button"
                  onClick={() =>
                    onPlanFutureEvent ? onPlanFutureEvent() : onNavigate('eventos')
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#F4B400] text-[#0A2E6E] text-xs font-bold hover:bg-[#E0A300] transition-colors shrink-0 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Planear</span>
                </button>
              )}
            </div>
          </div>

          {activeEventShowcase ? (() => {
            const ev = activeEventShowcase.event;
            const isFuture = activeEventShowcase.kind === 'future';
            const thumb = ev.imageUrls && ev.imageUrls.length > 0 ? ev.imageUrls[0] : '';
            return (
              <div
                key={`${eventShowcaseIdx}_${ev.id}`}
                className={`animate-family-swap p-3.5 rounded-xl border flex items-start gap-3.5 ${
                  isFuture
                    ? 'bg-emerald-50/65 border-emerald-200/90'
                    : 'bg-[#F2F6FC] border-[#DCE6F5]'
                }`}
              >
                <div
                  className={`w-14 h-14 rounded-xl overflow-hidden flex items-center justify-center shrink-0 border-2 ${
                    isFuture
                      ? 'bg-emerald-100/80 border-emerald-400 text-emerald-700'
                      : 'bg-white border-[#155EEF]/35 text-[#0A2E6E]'
                  }`}
                >
                  {thumb ? (
                    <FamilyImage
                      src={thumb}
                      alt={ev.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Calendar className="w-6 h-6" />
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wide ${
                        isFuture
                          ? 'bg-emerald-600 text-white'
                          : 'bg-[#0A2E6E] text-white'
                      }`}
                    >
                      {isFuture ? 'Evento Futuro' : 'Evento Passado'}
                    </span>
                    <span
                      className={`font-mono text-[10.5px] font-bold tabular-nums px-1.5 py-0.5 rounded bg-white border ${
                        isFuture
                          ? 'text-emerald-800 border-emerald-200'
                          : 'text-[#0A2E6E] border-[#DCE6F5]'
                      }`}
                    >
                      {ev.date}
                      {ev.plannedTime ? ` · ${ev.plannedTime}` : ''}
                    </span>
                  </div>
                  <p className="text-sm font-bold text-[#0A2E6E] leading-snug break-words">{ev.title}</p>
                  <p className="text-[11px] text-slate-600 flex items-center gap-1 min-w-0">
                    <MapPin
                      className={`w-3 h-3 shrink-0 ${
                        isFuture ? 'text-emerald-700' : 'text-[#155EEF]'
                      }`}
                    />
                    <span className="truncate">{ev.location || settings.village}</span>
                  </p>
                </div>
              </div>
            );
          })() : (
            <div className="p-4 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] text-xs text-slate-600 leading-relaxed">
              Ainda não há eventos registados. Clique em <strong>Planear</strong> para agendar o próximo encontro familiar.
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            {alternatingEventsSequence.length > 1 ? (
              <span className="text-[11px] text-slate-500 tabular-nums">
                {(eventShowcaseIdx % alternatingEventsSequence.length) + 1} de{' '}
                {alternatingEventsSequence.length}
              </span>
            ) : (
              <span className="text-[11px] text-slate-500 tabular-nums">
                {events.length} registos totais
              </span>
            )}
            <button
              type="button"
              onClick={() => onNavigate('eventos')}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 hover:text-[#0A2E6E] transition-colors"
            >
              <span>Ver Todos os Eventos</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Live Unified Family Feed Section (Posts, Events, Stories & Remedies — Newest on Top) */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[#0A2E6E]">
              Feed Cronológico da Família
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {unifiedFeed.length === 0
                ? 'Sem registos publicados ainda — partilhe publicações, eventos, histórias ou receitas.'
                : `${unifiedFeed.length} ${
                    unifiedFeed.length === 1 ? 'registo publicado' : 'registos publicados'
                  } · Mais novos em cima, mais antigos em baixo`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('redesocial')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] transition-colors self-start sm:self-auto whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Nova Publicação</span>
          </button>
        </div>

        {/* Feed Category Filter Strip */}
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'all' as const, label: 'Todos', count: unifiedFeed.length },
            { id: 'post' as const, label: 'Publicações', count: visiblePosts.length },
            { id: 'event' as const, label: 'Eventos', count: feedVisibleEvents.length },
            ...(isCoreFamilyMember
              ? [
                  { id: 'story' as const, label: 'Histórias', count: feedVisibleStories.length },
                  { id: 'remedy' as const, label: 'Receitas', count: feedVisibleRemedies.length },
                ]
              : []),
          ].map((tab) => {
            const active = feedKindFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFeedKindFilter(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                  active
                    ? 'bg-[#0A2E6E] text-white border-[#0A2E6E]'
                    : 'bg-white text-slate-700 border-[#DCE6F5] hover:bg-[#F2F6FC] hover:text-[#0A2E6E]'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`font-mono text-[10.5px] tabular-nums ${
                    active ? 'text-[#F4B400]' : 'text-slate-400'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {filteredUnifiedFeed.length === 0 ? (
          <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center">
            <MessageSquare className="w-10 h-10 text-slate-300 mx-auto mb-3" />
            <p className="text-sm font-semibold text-[#0A2E6E]">
              Ainda não há registos nesta vista do feed.
            </p>
            <p className="text-xs text-slate-500 mt-1 mb-4">
              Publicações, eventos, histórias e receitas tradicionais publicadas aparecem aqui ordenados cronologicamente.
            </p>
            <button
              type="button"
              onClick={() =>
                onNavigate(
                  feedKindFilter === 'event'
                    ? 'eventos'
                    : feedKindFilter === 'story'
                    ? 'historias'
                    : feedKindFilter === 'remedy'
                    ? 'receitas'
                    : 'redesocial'
                )
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#F4B400] text-[#0A2E6E] text-xs font-bold hover:bg-[#E0A300]"
            >
              <span>Publicar Agora</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {filteredUnifiedFeed.map((entry) => {
              if (entry.kind === 'event') {
                const ev = entry.item;
                const todayIso = new Date().toISOString().slice(0, 10);
                const isFuture =
                  ev.eventStatus === 'planned' || (!ev.isHistorical && ev.date >= todayIso);
                const evPhotos = ev.imageUrls || [];
                return (
                  <article
                    key={entry.key}
                    className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden"
                  >
                    <div className="p-4 sm:p-5 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                              isFuture
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                : 'bg-[#DCEEFF] border-[#DCE6F5] text-[#0A2E6E]'
                            }`}
                          >
                            <Calendar className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wide ${
                                  isFuture
                                    ? 'bg-emerald-600 text-white'
                                    : ev.isHistorical
                                    ? 'bg-[#0A2E6E] text-white'
                                    : 'bg-[#155EEF] text-white'
                                }`}
                              >
                                {ev.isHistorical
                                  ? 'Marco Histórico'
                                  : isFuture
                                  ? 'Evento Futuro'
                                  : 'Evento Publicado'}
                              </span>
                              <span className="text-xs font-semibold text-slate-600">
                                {ev.eventType}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                              <span className="font-mono font-semibold text-[#0A2E6E] tabular-nums">
                                {ev.date}
                                {ev.plannedTime ? ` · ${ev.plannedTime}` : ''}
                              </span>
                              {ev.location && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="inline-flex items-center gap-1">
                                    <MapPin className="w-3 h-3 text-slate-400" />
                                    {ev.location}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onNavigate('eventos')}
                          className="text-xs font-semibold text-[#155EEF] hover:underline whitespace-nowrap shrink-0"
                        >
                          Ver em Eventos
                        </button>
                      </div>
                      <h3 className="text-base font-bold text-[#0A2E6E] leading-snug break-words">
                        {ev.title}
                      </h3>
                      {ev.summary &&
                        (parseChronologicalSlices(ev.summary, ev.date).some((s) => s.hasExplicitDate) ? (
                          <ChronologicalTextView text={ev.summary} fallbackDateLabel={ev.date} compact />
                        ) : (
                          <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line break-words">
                            {ev.summary}
                          </p>
                        ))}
                      {evPhotos.length > 0 && (
                        <PhotoGalleryGrid
                          photos={evPhotos}
                          captions={ev.photoCaptions}
                          altPrefix={ev.title}
                          onPhotoClick={(idx) => {
                            setLightboxImages(evPhotos);
                            setLightboxIdx(idx);
                          }}
                          className="pt-1"
                        />
                      )}
                    </div>
                  </article>
                );
              }

              if (entry.kind === 'story') {
                const st = entry.item;
                const stPhotos = (st.photos || []).map((ph) => ph.url).filter(Boolean);
                const stCaptions = (st.photos || []).map((ph) => ph.caption || '');
                return (
                  <article
                    key={entry.key}
                    className="bg-white border border-purple-200/80 rounded-2xl overflow-hidden"
                  >
                    <div className="p-4 sm:p-5 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-xl bg-purple-50 border border-purple-200 text-purple-700 flex items-center justify-center shrink-0">
                            <BookOpen className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-purple-700 text-white text-[10px] font-extrabold uppercase tracking-wide">
                                História Familiar
                              </span>
                              <span className="text-xs font-semibold text-purple-800">
                                {st.category}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                              <span className="font-mono font-semibold text-purple-900 tabular-nums">
                                {st.eraOrDate}
                              </span>
                              {(st.village || st.location) && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="inline-flex items-center gap-1">
                                    <MapPin className="w-3 h-3 text-slate-400" />
                                    {st.village || st.location}
                                  </span>
                                </>
                              )}
                              {st.narrator && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>Narr.: {st.narrator}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onNavigate('historias')}
                          className="text-xs font-semibold text-purple-700 hover:underline whitespace-nowrap shrink-0"
                        >
                          Abrir Histórias
                        </button>
                      </div>
                      <h3 className="text-base font-bold text-slate-900 leading-snug break-words">
                        {st.title}
                      </h3>
                      {parseChronologicalSlices(st.body, st.eraOrDate).some((s) => s.hasExplicitDate) ? (
                        <ChronologicalTextView text={st.body} fallbackDateLabel={st.eraOrDate} compact />
                      ) : (
                        <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line break-words">
                          {st.body}
                        </p>
                      )}
                      {stPhotos.length > 0 && (
                        <PhotoGalleryGrid
                          photos={stPhotos}
                          captions={stCaptions}
                          altPrefix={st.title}
                          onPhotoClick={(idx) => {
                            setLightboxImages(stPhotos);
                            setLightboxIdx(idx);
                          }}
                          className="pt-1"
                        />
                      )}
                    </div>
                  </article>
                );
              }

              if (entry.kind === 'remedy') {
                const rem = entry.item;
                const remPhotos = rem.photoUrl ? [rem.photoUrl] : [];
                return (
                  <article
                    key={entry.key}
                    className="bg-white border border-emerald-200/80 rounded-2xl overflow-hidden"
                  >
                    <div className="p-4 sm:p-5 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                            <Leaf className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-700 text-white text-[10px] font-extrabold uppercase tracking-wide">
                                Receita Tradicional
                              </span>
                              <span className="text-xs font-semibold text-emerald-800">
                                {rem.diseaseName}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                              <span>Por {rem.authorName}</span>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">{formatPostDate(rem.createdAt)}</span>
                              {rem.originOrSource && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>{rem.originOrSource}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onNavigate('receitas')}
                          className="text-xs font-semibold text-emerald-700 hover:underline whitespace-nowrap shrink-0"
                        >
                          Ver Receitas
                        </button>
                      </div>
                      <h3 className="text-base font-bold text-slate-900 leading-snug break-words">
                        {rem.title}
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                        <div className="p-2.5 rounded-xl bg-emerald-50/50 border border-emerald-100">
                          <p className="font-bold text-emerald-900 uppercase text-[10px] tracking-wide mb-0.5">
                            Ingredientes / Ervas
                          </p>
                          <p className="text-slate-700 whitespace-pre-line break-words line-clamp-4">
                            {rem.ingredients}
                          </p>
                        </div>
                        <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/70">
                          <p className="font-bold text-[#0A2E6E] uppercase text-[10px] tracking-wide mb-0.5">
                            Preparação & Dosagem
                          </p>
                          <p className="text-slate-700 whitespace-pre-line break-words line-clamp-4">
                            {rem.preparation}
                            {rem.dosage ? `\nDosagem: ${rem.dosage}` : ''}
                          </p>
                        </div>
                      </div>
                      {remPhotos.length > 0 && (
                        <PhotoGalleryGrid
                          photos={remPhotos}
                          altPrefix={rem.title}
                          onPhotoClick={(idx) => {
                            setLightboxImages(remPhotos);
                            setLightboxIdx(idx);
                          }}
                          className="pt-1"
                        />
                      )}
                    </div>
                  </article>
                );
              }

              const post = entry.item;
              const photos =
                post.imageUrls && post.imageUrls.length > 0
                  ? post.imageUrls
                  : post.imageUrl
                  ? [post.imageUrl]
                  : [];
              const dirAuthor = directoryByUid.get(post.authorUid);
              const avatarUrl = dirAuthor?.photoUrl;
              const username = dirAuthor?.username;
              const reacted = Boolean(userReactions[post.id]);
              const isExpanded = expandedPostId === post.id;

              return (
                <article
                  key={post.id}
                  className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden"
                >
                  <div className="p-4 sm:p-5 space-y-3">
                    {/* Post Author Header */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-full bg-[#DCEEFF] border border-[#DCE6F5] text-[#0A2E6E] font-bold text-xs flex items-center justify-center overflow-hidden shrink-0">
                          {avatarUrl ? (
                            <FamilyImage
                              src={avatarUrl}
                              alt={post.authorName}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            post.authorName.slice(0, 2).toUpperCase()
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="text-sm font-bold text-[#0A2E6E] truncate">
                              {post.authorName}
                            </span>
                            {username && (
                              <span className="text-xs font-mono text-[#155EEF]">
                                @{username}
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                            <span>{ROLE_DISPLAY[post.authorRole] || 'Membro'}</span>
                            {post.authorLocation && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="inline-flex items-center gap-1">
                                  <MapPin className="w-3 h-3 text-slate-400" />
                                  {post.authorLocation}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{formatPostDate(post.createdAt)}</span>
                            {post.referenceDate && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono text-[11px] font-semibold text-[#155EEF] bg-[#DCEEFF]/60 px-1.5 py-0.5 rounded">
                                  Ref.: {post.referenceDate}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      {onOpenPost && (
                        <button
                          type="button"
                          onClick={() => onOpenPost(post.id)}
                          className="text-xs font-semibold text-[#155EEF] hover:underline whitespace-nowrap shrink-0"
                        >
                          Abrir na Rede
                        </button>
                      )}
                    </div>

                    {/* Title & Body */}
                    {post.visibility === 'private_mentions' && (
                      <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-bold">
                        <span>Privado · Apenas Mencionados</span>
                      </div>
                    )}
                    {post.title && (
                      <h3 className="text-base font-bold text-slate-900">{post.title}</h3>
                    )}
                    {parseChronologicalSlices(post.content).some((s) => s.hasExplicitDate) ? (
                      <ChronologicalTextView text={post.content} compact />
                    ) : (
                      <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line break-words">
                        {post.content}
                      </p>
                    )}

                    {/* Photos Grid (auto-rotates smoothly when multiple photos) */}
                    {photos.length > 0 && (
                      <PhotoGalleryGrid
                        photos={photos}
                        captions={post.photoCaptions}
                        altPrefix={post.title || `Fotografia de ${post.authorName}`}
                        onPhotoClick={(idx) => {
                          setLightboxImages(photos);
                          setLightboxIdx(idx);
                        }}
                        className="pt-1"
                      />
                    )}

                    {/* Action Bar: Reaction, Comments Toggle */}
                    <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 sm:gap-3">
                        <button
                          type="button"
                          disabled={!currentUser || togglingReactionId === post.id}
                          onClick={() => void handleToggleReaction(post)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                            reacted
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : 'bg-slate-50 text-slate-700 border border-slate-200 hover:bg-blue-50 hover:text-[#155EEF]'
                          }`}
                        >
                          <Heart
                            className={`w-3.5 h-3.5 ${reacted ? 'fill-rose-600 text-rose-600' : ''}`}
                          />
                          <span className="tabular-nums">
                            {reacted ? 'Gostei' : 'Gostar'} ({post.reactionsCount || 0})
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setExpandedPostId(isExpanded ? null : post.id);
                            setCommentText('');
                          }}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                            isExpanded
                              ? 'bg-[#DCEEFF] text-[#0A2E6E] border border-[#155EEF]/30'
                              : 'bg-slate-50 text-slate-700 border border-slate-200 hover:bg-blue-50 hover:text-[#155EEF]'
                          }`}
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span className="tabular-nums">
                            Comentários ({post.commentsCount || 0})
                          </span>
                        </button>
                      </div>

                      {post.approvedForHome && (
                        <span className="text-[11px] font-semibold text-emerald-700">
                          Aprovado para Página Principal
                        </span>
                      )}
                    </div>

                    {/* Animated Rotating Comment Ticker when collapsed */}
                    {!isExpanded && (previewCommentsByPost[post.id]?.length || 0) > 0 && (
                      <AnimatedCommentTicker
                        comments={(previewCommentsByPost[post.id] || []).map((c) => ({
                          id: c.id,
                          authorName: c.authorName,
                          authorPhotoUrl: directoryByUid.get(c.authorUid)?.photoUrl,
                          text: c.text,
                        }))}
                        onOpenComments={() => {
                          setExpandedPostId(post.id);
                          setCommentText('');
                        }}
                      />
                    )}

                    {/* Inline Comments Thread */}
                    {isExpanded && (
                      <div className="mt-3 pt-3 border-t border-slate-100 bg-[#F7FAFF] rounded-xl p-3.5 space-y-3">
                        {expandedComments.length === 0 ? (
                          <p className="text-xs text-slate-500">
                            Ainda sem comentários nesta publicação. Seja o primeiro a comentar.
                          </p>
                        ) : (
                          <div className="space-y-2 max-h-60 overflow-y-auto">
                            {expandedComments.map((c) => (
                              <div
                                key={c.id}
                                className="bg-white border border-slate-200/80 rounded-lg px-3 py-2 text-xs"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-bold text-[#0A2E6E]">{c.authorName}</span>
                                  <span className="text-[11px] text-slate-400 tabular-nums">
                                    {formatPostDate(c.createdAt)}
                                  </span>
                                </div>
                                <p className="text-slate-700 mt-1 break-words">{c.text}</p>
                              </div>
                            ))}
                          </div>
                        )}

                        {currentUser && isCoreFamilyMember && (
                          <form
                            onSubmit={(e) => void handleSubmitFeedComment(e, post)}
                            className="flex items-center gap-2"
                          >
                            <input
                              type="text"
                              value={commentText}
                              onChange={(e) => setCommentText(e.target.value)}
                              placeholder="Escreva um comentário..."
                              maxLength={800}
                              className="flex-1 min-w-0 px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
                            />
                            <button
                              type="submit"
                              disabled={submittingComment || !commentText.trim()}
                              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] disabled:opacity-50 shrink-0"
                            >
                              <Send className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Enviar</span>
                            </button>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Lightbox Modal */}
      {lightboxImages && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/90 flex items-center justify-center p-4"
          onClick={() => setLightboxImages(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxImages(null)}
            aria-label="Fechar visualização"
            className="absolute top-4 right-4 p-2 rounded-full bg-white/15 text-white hover:bg-white/25"
          >
            <X className="w-6 h-6" />
          </button>

          {lightboxImages.length > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxIdx((i) => (i - 1 + lightboxImages.length) % lightboxImages.length);
              }}
              aria-label="Imagem anterior"
              className="absolute left-3 sm:left-6 p-2.5 rounded-full bg-white/15 text-white hover:bg-white/25"
            >
              <ChevronLeft className="w-6 h-6" />
            </button>
          )}

          <div
            className="max-w-4xl max-h-[85vh] w-full flex items-center justify-center"
            onClick={(e) => e.stopPropagation()}
          >
            <FamilyImage
              src={lightboxImages[lightboxIdx]}
              alt={`Fotografia ${lightboxIdx + 1}`}
              className="max-h-[82vh] max-w-full rounded-xl object-contain"
            />
          </div>

          {lightboxImages.length > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxIdx((i) => (i + 1) % lightboxImages.length);
              }}
              aria-label="Próxima imagem"
              className="absolute right-3 sm:right-6 p-2.5 rounded-full bg-white/15 text-white hover:bg-white/25"
            >
              <ChevronRight className="w-6 h-6" />
            </button>
          )}
        </div>
      )}
    </div>
  );
};
