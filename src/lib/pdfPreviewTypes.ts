import {
  Contribution,
  EventAttendance,
  EventComment,
  Expense,
  FamilyDocument,
  FamilyEnterprise,
  FamilyEvent,
  FamilyLoan,
  FamilyMember,
  FamilySettings,
  FamilyStory,
  KinshipAssertion,
  MemberContact,
  MemberUploadedDocument,
  PostComment,
  SocialPost,
  TraditionalDisease,
  TraditionalRemedy,
} from '../types/family';

export type PreviewablePdfKind =
  | 'members'
  | 'member'
  | 'treasury'
  | 'history'
  | 'dossier'
  | 'story'
  | 'event'
  | 'remedies';

export interface EditablePreviewPhoto {
  id: string;
  url: string;
  caption: string;
  sourceLabel?: string;
  date?: string;
}

export interface EditablePreviewComment {
  id: string;
  authorName: string;
  dateLabel?: string;
  text: string;
}

export interface EditablePreviewEntry {
  id: string;
  kind: 'event' | 'post' | 'story' | 'document' | 'member_doc' | 'remedy';
  title: string;
  date: string;
  subtitle?: string;
  body: string;
  comments: EditablePreviewComment[];
  photos: EditablePreviewPhoto[];
}

export interface EditablePreviewRow {
  id: string;
  title: string;
  subtitle: string;
  meta: string;
  note?: string;
}

export interface PdfCuratedDraft {
  kind: PreviewablePdfKind;
  documentTitle: string;
  documentSubtitle: string;
  bioText?: string;
  autobiographyText?: string;
  narrativeText?: string;
  entries?: EditablePreviewEntry[];
  rows?: EditablePreviewRow[];
  photos: EditablePreviewPhoto[];
  comments?: EditablePreviewComment[];
}

export interface PdfPreviewSourcePayload {
  kind: PreviewablePdfKind;
  settings: FamilySettings;
  filterLabel?: string;
  members?: FamilyMember[];
  member?: FamilyMember;
  allMembers?: FamilyMember[];
  contact?: MemberContact | null;
  kinshipAssertions?: KinshipAssertion[];
  events?: FamilyEvent[];
  event?: FamilyEvent;
  attendances?: EventAttendance[];
  documents?: FamilyDocument[];
  posts?: SocialPost[];
  stories?: FamilyStory[];
  story?: FamilyStory;
  memberDocuments?: MemberUploadedDocument[];
  contributions?: Contribution[];
  expenses?: Expense[];
  loans?: FamilyLoan[];
  enterprises?: FamilyEnterprise[];
  eventCommentsByEvent?: Record<string, EventComment[]>;
  postCommentsByPost?: Record<string, PostComment[]>;
  remedies?: TraditionalRemedy[];
  diseases?: TraditionalDisease[];
  treasuryReportMode?: 'detailed' | 'summary';
  treasuryMemberRows?: import('./treasuryUtils').MemberTreasuryReportRow[];
}
