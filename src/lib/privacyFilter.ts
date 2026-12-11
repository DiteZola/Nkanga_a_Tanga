import { normalizeText } from './antiDuplication';
import {
  FamilyEvent,
  FamilyMember,
  SocialPost,
  UserAccount,
} from '../types/family';

export interface PrivacyViewer {
  uid?: string;
  linkedMemberId?: string;
  displayName?: string;
  isElderOrAdmin?: boolean;
}

export function buildPrivacyViewer(
  account?: Partial<UserAccount> | null,
  members?: FamilyMember[]
): PrivacyViewer {
  if (!account) return {};
  const linked =
    account.linkedMemberId ||
    members?.find(
      (m) =>
        (account.uid && m.linkedUid === account.uid) ||
        (account.displayName && m.normalizedName === normalizeText(account.displayName))
    )?.id;
  return {
    uid: account.uid,
    linkedMemberId: linked,
    displayName: account.displayName,
    isElderOrAdmin: account.role === 'super_admin' || account.role === 'elder',
  };
}

function matchesMentionOrVisibility(
  item: {
    authorUid?: string;
    createdBy?: string;
    mentionedUids?: string[];
    mentionedMemberIds?: string[];
    mentionedNames?: string[];
    relatedMemberIds?: string[];
    relatedMemberNames?: string[];
    visibleToUids?: string[];
    visibleToMemberIds?: string[];
    textBody?: string;
  },
  viewer: PrivacyViewer
): boolean {
  const uid = viewer.uid?.trim();
  const memberId = viewer.linkedMemberId?.trim();
  const normName = viewer.displayName ? normalizeText(viewer.displayName) : '';

  if (uid && (item.authorUid === uid || item.createdBy === uid)) return true;
  if (uid && item.visibleToUids?.includes(uid)) return true;
  if (uid && item.mentionedUids?.includes(uid)) return true;
  if (memberId && item.visibleToMemberIds?.includes(memberId)) return true;
  if (memberId && item.mentionedMemberIds?.includes(memberId)) return true;
  if (memberId && item.relatedMemberIds?.includes(memberId)) return true;
  if (normName && normName.length >= 3) {
    if (item.mentionedNames?.some((n) => normalizeText(n) === normName)) return true;
    if (item.relatedMemberNames?.some((n) => normalizeText(n) === normName)) return true;
    if (item.textBody && normalizeText(item.textBody).includes(`@${normName}`)) return true;
  }
  return false;
}

export function isPostVisibleToViewer(post: SocialPost, viewer: PrivacyViewer): boolean {
  if (post.visibility !== 'private_mentions') return true;
  return matchesMentionOrVisibility(
    {
      authorUid: post.authorUid,
      mentionedUids: post.mentionedUids,
      mentionedMemberIds: post.mentionedMemberIds,
      mentionedNames: post.mentionedNames,
      relatedMemberIds: post.relatedMemberIds,
      relatedMemberNames: post.relatedMemberNames,
      visibleToUids: post.visibleToUids,
      visibleToMemberIds: post.visibleToMemberIds,
      textBody: `${post.title || ''} ${post.content}`,
    },
    viewer
  );
}

export function isEventVisibleToViewer(event: FamilyEvent, viewer: PrivacyViewer): boolean {
  if (event.visibility !== 'private_mentions') return true;
  return matchesMentionOrVisibility(
    {
      createdBy: event.createdBy,
      mentionedUids: event.mentionedUids,
      mentionedMemberIds: event.mentionedMemberIds,
      mentionedNames: event.mentionedNames,
      relatedMemberIds: event.relatedMemberIds,
      relatedMemberNames: event.relatedMemberNames,
      visibleToUids: event.visibleToUids,
      visibleToMemberIds: event.visibleToMemberIds,
      textBody: `${event.title} ${event.summary}`,
    },
    viewer
  );
}

export function isPostEligibleForFamilyDossier(post: SocialPost): boolean {
  return post.visibility !== 'private_mentions' && Boolean(post.approvedForOfficialDoc);
}

export function isEventEligibleForFamilyDossier(event: FamilyEvent): boolean {
  return event.visibility !== 'private_mentions' && event.approvedForOfficialDoc !== false;
}

export function resolveEventParticipantsLabel(
  mentionedMemberIds: string[],
  members: FamilyMember[]
): {
  visibleToUids: string[];
  visibleToMemberIds: string[];
  mentionedNames: string[];
} {
  const byId = new Map(members.map((m) => [m.id, m]));
  const uids = new Set<string>();
  const memberIds = new Set<string>();
  const names = new Set<string>();
  for (const id of mentionedMemberIds) {
    const m = byId.get(id);
    if (!m) continue;
    memberIds.add(m.id);
    names.add(m.fullName);
    if (m.linkedUid) uids.add(m.linkedUid);
  }
  return {
    visibleToUids: Array.from(uids).slice(0, 30),
    visibleToMemberIds: Array.from(memberIds).slice(0, 30),
    mentionedNames: Array.from(names).slice(0, 20),
  };
}
