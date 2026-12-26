export type UserRole = 'super_admin' | 'elder' | 'treasurer' | 'secretary' | 'member';
export type AccountStatus = 'active' | 'pending' | 'suspended' | 'rejected';
export type ProfileCategory = 'familia' | 'amigo' | 'convidado';
export type LineageType =
  | 'familia_materna'
  | 'filho_paterno'
  | 'neto_geracao'
  | 'conjuge'
  | 'amigo'
  | 'convidado';
export type CurrencyCode = 'AOA' | 'EUR' | 'USD';
export type VitalStatus = 'alive' | 'deceased';
export type PlatformAccessStatus = 'active_user' | 'offline_no_phone' | 'not_registered_yet';
export type DocumentType = 'BI' | 'Passaporte' | 'Cedula' | 'CartaoResidencia' | 'Outro';
export type ReactionType = 'like' | 'love' | 'pride' | 'celebrate';
export type FileDownloadScope = 'todos' | 'membros' | 'tesouraria' | 'eventos' | 'documentos';
export type FileDownloadReason =
  | 'Festa / Cerimonia Familiar'
  | 'Registo Pessoal'
  | 'Consulta Genealogica'
  | 'Assunto Oficial'
  | 'Outro';

export const FAMILY_ID = 'ne-nkanga' as const;
export const MAX_IMAGE_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_POST_IMAGES = 8;

export type CustomFieldType = 'text' | 'number' | 'date' | 'url';
export type MemberDocumentScope = 'self' | 'member' | 'family';
export type MemberDocumentFileType = 'image' | 'pdf';
export type MemberDocumentCategory =
  | 'Biografia'
  | 'Autobiografia'
  | 'Certidao'
  | 'Identificacao'
  | 'Memoria'
  | 'Historia Familiar'
  | 'Comprovativo'
  | 'Outro';
export type LoanInterestPeriod = 'monthly' | 'annual';

export type ContentVisibility = 'family' | 'private_mentions';

export const FIELD_LIMITS = {
  username: 40,
  fullName: 140,
  familyName: 80,
  branchName: 100,
  country: 80,
  provinceOrCity: 100,
  municipality: 100,
  originVillage: 80,
  occupation: 120,
  biography: 8000,
  autobiography: 8000,
  documentNumber: 40,
  phone: 15,
  email: 160,
  address: 240,
  title: 160,
  summary: 4000,
  eventSummary: 4000,
  notes: 400,
  postContent: 4000,
  commentText: 800,
  fundOrigin: 120,
  customFieldLabel: 80,
  customFieldValue: 400,
  relationLabel: 80,
  storyBody: 12000,
  storyEraOrDate: 80,
  photoCaption: 220,
  diseaseName: 120,
  remedyIngredients: 4000,
  remedyPreparation: 6000,
  remedyDosage: 1500,
  remedyNotes: 2000,
} as const;

export function sanitizePhoneDigits(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, FIELD_LIMITS.phone);
}

export interface CustomMemberField {
  id: string;
  label: string;
  fieldType: CustomFieldType;
  value: string;
}

export interface UserAccount {
  uid: string;
  familyId: typeof FAMILY_ID;
  username?: string;
  displayName: string;
  email: string;
  role: UserRole;
  status: AccountStatus;
  profileCategory?: ProfileCategory;
  lineageType?: LineageType;
  familyName?: string;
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
  fatherPhotoUrl?: string;
  motherCountry?: string;
  motherProvince?: string;
  motherMunicipality?: string;
  motherPhotoUrl?: string;
  country?: string;
  provinceOrCity?: string;
  municipality?: string;
  phone?: string;
  address?: string;
  birthDate?: string;
  gender?: 'M' | 'F';
  documentType?: DocumentType;
  documentNumber?: string;
  photoUrl?: string;
  linkedMemberId?: string;
  approvedBy?: string;
  treasuryAccessRevoked?: boolean;
  treasuryAccessRevokedBy?: string;
  treasuryAccessRevokedAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface MemberDirectoryEntry {
  uid: string;
  familyId: typeof FAMILY_ID;
  username?: string;
  displayName: string;
  role: UserRole;
  profileCategory?: ProfileCategory;
  lineageType?: LineageType;
  familyName?: string;
  village: string;
  country?: string;
  provinceOrCity?: string;
  photoUrl?: string;
  isOnline?: boolean;
  lastSeenAt?: unknown;
  status: 'active' | 'suspended';
  treasuryAccessRevoked?: boolean;
  treasuryAccessRevokedBy?: string;
  treasuryAccessRevokedAt?: unknown;
  updatedAt?: unknown;
}

export interface HeroPhotoSlide {
  id: string;
  imageUrl: string;
  caption: string;
}

export interface FamilySettings {
  familyId: typeof FAMILY_ID;
  familyName: string;
  village: string;
  region: string;
  country: string;
  motto: string;
  mission: string;
  currency: CurrencyCode;
  heroImageUrl?: string;
  heroGallery?: HeroPhotoSlide[];
  villageImageUrl?: string;
  villageGallery?: HeroPhotoSlide[];
  logoImageUrl?: string;
  defaultLoanInterestRate?: number;
  defaultLoanInterestPeriod?: LoanInterestPeriod;
  updatedBy: string;
  updatedAt?: unknown;
}

export interface PublicHighlight {
  id: string;
  familyId: typeof FAMILY_ID;
  sourcePostId?: string;
  title: string;
  caption: string;
  imageUrl: string;
  imageUrls?: string[];
  authorName: string;
  reactionsCount: number;
  commentsCount: number;
  featuredComment?: string;
  approvedForPublic: boolean;
  approvedByUid: string;
  approvedByName: string;
  publishedAt?: unknown;
}

export interface PublicEvent {
  id: string;
  familyId: typeof FAMILY_ID;
  sourceEventId?: string;
  title: string;
  eventType: EventType;
  date: string;
  location: string;
  summary: string;
  eventStatus?: EventStatus;
  plannedTime?: string;
  approvedForPublic: boolean;
  approvedByUid: string;
  publishedAt?: unknown;
}

export interface SocialPost {
  id: string;
  familyId: typeof FAMILY_ID;
  authorUid: string;
  authorName: string;
  authorRole: UserRole;
  authorLocation?: string;
  title?: string;
  referenceDate?: string;
  content: string;
  imageUrl?: string;
  imageUrls?: string[];
  photoCaptions?: string[];
  imageSizeBytes?: number;
  mentionedNames?: string[];
  mentionedMemberIds?: string[];
  mentionedUids?: string[];
  visibility?: ContentVisibility;
  visibleToUids?: string[];
  visibleToMemberIds?: string[];
  relatedToSelf?: boolean;
  relatedMemberIds?: string[];
  relatedMemberNames?: string[];
  reactionsCount: number;
  commentsCount: number;
  approvedForHome: boolean;
  approvedForOfficialDoc: boolean;
  moderationStatus?: 'pending' | 'approved' | 'rejected';
  approvedBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PendingPost {
  id: string;
  familyId: typeof FAMILY_ID;
  authorUid: string;
  authorName: string;
  authorRole: UserRole;
  authorLocation?: string;
  title?: string;
  referenceDate?: string;
  content: string;
  imageUrl?: string;
  imageUrls?: string[];
  photoCaptions?: string[];
  imageSizeBytes?: number;
  mentionedNames?: string[];
  mentionedMemberIds?: string[];
  mentionedUids?: string[];
  visibility?: ContentVisibility;
  visibleToUids?: string[];
  visibleToMemberIds?: string[];
  relatedToSelf?: boolean;
  relatedMemberIds?: string[];
  relatedMemberNames?: string[];
  moderationStatus: 'pending' | 'rejected';
  rejectionReason?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PostComment {
  id: string;
  familyId: typeof FAMILY_ID;
  postId: string;
  authorUid: string;
  authorName: string;
  authorRole: UserRole;
  text: string;
  mentionedNames?: string[];
  mentionedMemberIds?: string[];
  mentionedUids?: string[];
  approvedForHome: boolean;
  createdAt?: unknown;
}

export interface PostReaction {
  id: string;
  familyId: typeof FAMILY_ID;
  postId: string;
  uid: string;
  authorName: string;
  reactionType: ReactionType;
  createdAt?: unknown;
}

export interface Conversation {
  id: string;
  familyId: typeof FAMILY_ID;
  participants: string[];
  lastMessage: string;
  lastSenderUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ChatMessage {
  id: string;
  familyId: typeof FAMILY_ID;
  convId: string;
  senderUid: string;
  senderName: string;
  text: string;
  imageUrl?: string;
  createdAt?: unknown;
}

export interface FamilyMember {
  id: string;
  familyId: typeof FAMILY_ID;
  memberCode: string;
  fullName: string;
  normalizedName: string;
  gender: 'M' | 'F';
  birthDate: string;
  vitalStatus: VitalStatus;
  deathDate?: string;
  deathPlace?: string;
  platformAccessStatus?: PlatformAccessStatus;
  linkedUid?: string;
  generation: number;
  lineageType?: LineageType;
  username?: string;
  familyName?: string;
  fatherFamilyName?: string;
  motherFamilyName?: string;
  branchName: string;
  fatherId?: string;
  motherId?: string;
  spouseId?: string;
  spouseIds?: string[];
  spouseNames?: string[];
  fatherName?: string;
  motherName?: string;
  fatherVillage?: string;
  motherVillage?: string;
  fatherCountry?: string;
  fatherProvince?: string;
  fatherMunicipality?: string;
  fatherPhotoUrl?: string;
  motherCountry?: string;
  motherProvince?: string;
  motherMunicipality?: string;
  motherPhotoUrl?: string;
  residesInAngola: boolean;
  country: string;
  provinceOrCity: string;
  municipality?: string;
  originVillage: string;
  occupation?: string;
  biography?: string;
  autobiography?: string;
  customFields?: CustomMemberField[];
  documentHash?: string;
  identitySignature: string;
  photoUrl?: string;
  approvedForOfficialDoc?: boolean;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface MemberContact {
  familyId: typeof FAMILY_ID;
  memberId: string;
  ownerUid: string;
  documentType: DocumentType;
  documentNumber?: string;
  phone?: string;
  email?: string;
  address?: string;
  updatedAt?: unknown;
}

export interface MemberIdentityIndex {
  id: string;
  familyId: typeof FAMILY_ID;
  indexType: 'signature' | 'document';
  memberId: string;
  fullName: string;
  country: string;
  provinceOrCity: string;
  createdBy: string;
  createdAt?: unknown;
}

export type ContributionCategory =
  | 'Quota Mensal'
  | 'Fundo Aldeia Tanga'
  | 'Fundo Solidario'
  | 'Fundo Educacao'
  | 'Empresa Familiar'
  | 'Doacao Especial'
  | 'Receita de Evento'
  | 'Liquidacao Emprestimo'
  | 'Emprestimo Recebido';

export interface Contribution {
  id: string;
  familyId: typeof FAMILY_ID;
  memberId?: string;
  memberName: string;
  originRegion: 'Angola' | 'Diaspora';
  country: string;
  category: ContributionCategory;
  amount: number;
  currency: CurrencyCode;
  amountAOA: number;
  date: string;
  reference?: string;
  fundOrigin?: string;
  status: 'confirmed' | 'pending';
  notes?: string;
  eventId?: string;
  eventTitle?: string;
  loanId?: string;
  settlementId?: string;
  principalPortionAOA?: number;
  interestPortionAOA?: number;
  recordedBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type ExpenseCategory =
  | 'Apoio Social'
  | 'Saude'
  | 'Educacao'
  | 'Infraestrutura Tanga'
  | 'Eventos Familiares'
  | 'Administrativo'
  | 'Concessao Emprestimo'
  | 'Liquidacao Divida';

export interface Expense {
  id: string;
  familyId: typeof FAMILY_ID;
  title: string;
  category: ExpenseCategory;
  amountAOA: number;
  date: string;
  beneficiary: string;
  status: 'approved' | 'paid' | 'pending';
  notes?: string;
  eventId?: string;
  eventTitle?: string;
  loanId?: string;
  settlementId?: string;
  principalPortionAOA?: number;
  interestPortionAOA?: number;
  recordedBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type LoanType = 'emprestimo_concedido' | 'divida_contraida';
export type LoanStatus = 'active' | 'partially_paid' | 'settled';
export type LoanPaymentMethod = 'Dinheiro' | 'Transferencia' | 'Multicaixa' | 'Outro';

export interface FamilyLoan {
  id: string;
  familyId: typeof FAMILY_ID;
  loanType: LoanType;
  partyName: string;
  memberId?: string;
  debtorUid?: string;
  eventId?: string;
  eventTitle?: string;
  principalAOA: number;
  paidAmountAOA: number;
  remainingAmountAOA: number;
  interestRatePercent?: number;
  interestPeriod?: LoanInterestPeriod;
  date: string;
  dueDate?: string;
  settledDate?: string;
  fundOrigin?: string;
  purpose: string;
  notes?: string;
  status: LoanStatus;
  recordedBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LoanSettlement {
  id: string;
  familyId: typeof FAMILY_ID;
  loanId: string;
  amountAOA: number;
  principalPortionAOA?: number;
  interestPortionAOA?: number;
  fundOrigin?: string;
  date: string;
  paymentMethod: LoanPaymentMethod;
  treasuryPosted: boolean;
  notes?: string;
  recordedBy: string;
  recordedByName: string;
  createdAt?: unknown;
}

export interface FamilyEnterprise {
  id: string;
  familyId: typeof FAMILY_ID;
  name: string;
  sector: string;
  location: string;
  inAngola: boolean;
  managerName: string;
  managerMemberId?: string;
  annualContributionAOA: number;
  status: 'active' | 'planning' | 'paused';
  description?: string;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type EventType =
  | 'Historia'
  | 'Assembleia'
  | 'Casamento'
  | 'Nascimento'
  | 'Homenagem'
  | 'Encontro Diaspora';

export type EventStatus = 'planned' | 'completed' | 'cancelled';

export interface FamilyEvent {
  id: string;
  familyId: typeof FAMILY_ID;
  title: string;
  eventType: EventType;
  date: string;
  plannedTime?: string;
  location: string;
  isHistorical: boolean;
  eventStatus?: EventStatus;
  approvedForPublic?: boolean;
  approvedForOfficialDoc?: boolean;
  summary: string;
  imageUrls?: string[];
  photoCaptions?: string[];
  mentionedNames?: string[];
  mentionedMemberIds?: string[];
  mentionedUids?: string[];
  relatedMemberIds?: string[];
  relatedMemberNames?: string[];
  visibility?: ContentVisibility;
  visibleToUids?: string[];
  visibleToMemberIds?: string[];
  attendeesCount?: number;
  commentsCount?: number;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface EventComment {
  id: string;
  familyId: typeof FAMILY_ID;
  eventId: string;
  authorUid: string;
  authorName: string;
  authorRole: UserRole;
  text: string;
  createdAt?: unknown;
}

export type StoryCategory =
  | 'Origem & Aldeia'
  | 'Linhagem & Ancestrais'
  | 'Tradicao & Cultura'
  | 'Biografia Coletiva'
  | 'Diaspora & Superacao'
  | 'Outro';

export interface StoryPhotoItem {
  url: string;
  caption: string;
}

export interface FamilyStory {
  id: string;
  familyId: typeof FAMILY_ID;
  title: string;
  category: StoryCategory;
  eraOrDate: string;
  location: string;
  village?: string;
  narrator?: string;
  body: string;
  photos?: StoryPhotoItem[];
  relatedMemberIds?: string[];
  relatedMemberNames?: string[];
  approvedForOfficialDoc: boolean;
  createdBy: string;
  authorName: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface EventAttendance {
  id: string;
  familyId: typeof FAMILY_ID;
  eventId: string;
  memberId?: string;
  uid?: string;
  fullName: string;
  familyName: string;
  photoUrl?: string;
  village?: string;
  lineageLabel?: string;
  notes?: string;
  markedByUid: string;
  createdAt?: unknown;
}

export type DocumentCategory =
  | 'Ata'
  | 'Estatuto'
  | 'Certidao'
  | 'Relatorio Financeiro'
  | 'Historia'
  | 'Outro';

export interface FamilyDocument {
  id: string;
  familyId: typeof FAMILY_ID;
  title: string;
  category: DocumentCategory;
  referenceCode?: string;
  issueDate: string;
  summary: string;
  approvedByElders?: boolean;
  authorName: string;
  createdBy: string;
  createdAt?: unknown;
}

export interface MemberUploadedDocument {
  id: string;
  familyId: typeof FAMILY_ID;
  title: string;
  category: MemberDocumentCategory;
  fileType: MemberDocumentFileType;
  mimeType: string;
  fileUrl: string;
  fileSizeBytes?: number;
  scope: MemberDocumentScope;
  targetMemberId?: string;
  targetMemberName?: string;
  docDate: string;
  summary?: string;
  approvedForOfficialDoc?: boolean;
  uploadedByUid: string;
  uploadedByName: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface KinshipAssertion {
  id: string;
  familyId: typeof FAMILY_ID;
  fromMemberId: string;
  fromMemberName: string;
  toMemberId: string;
  toMemberName: string;
  relationLabel: string;
  reverseRelationLabel?: string;
  notes?: string;
  createdByUid: string;
  createdByName: string;
  createdAt?: unknown;
}

export type CommunicationChannel = 'Comunicado Oficial' | 'Angola' | 'Diaspora' | 'Geral';

export interface FamilyCommunication {
  id: string;
  familyId: typeof FAMILY_ID;
  title: string;
  body: string;
  channel: CommunicationChannel;
  priority: 'normal' | 'important';
  authorUid: string;
  authorName: string;
  authorLocation?: string;
  createdAt?: unknown;
}

export interface FileDownloadRequest {
  id: string;
  familyId: typeof FAMILY_ID;
  requesterUid: string;
  requesterName: string;
  requesterRole: UserRole;
  fileScope: FileDownloadScope;
  reason: FileDownloadReason;
  purposeDetails?: string;
  status: 'pending' | 'approved' | 'rejected' | 'revoked';
  approvedByUid?: string;
  approvedByName?: string;
  expiresAtMs?: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type AuditCategory =
  | 'autenticacao'
  | 'membros'
  | 'parentesco'
  | 'rede_social'
  | 'financas'
  | 'documentos'
  | 'historias'
  | 'eventos'
  | 'remedios'
  | 'administracao'
  | 'seguranca'
  | 'sincronizacao';

export type AuditSeverity = 'info' | 'warning' | 'critical';

export interface SecurityAuditLog {
  id: string;
  familyId: typeof FAMILY_ID;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  action: string;
  category?: AuditCategory;
  severity?: AuditSeverity;
  targetType?: string;
  targetName?: string;
  targetId?: string;
  details: string;
  connectivity?: 'online' | 'offline';
  clientInfo?: string;
  clientTimestampMs?: number;
  metadata?: Record<string, string | number | boolean>;
  createdAt?: unknown;
}

export interface DeathReport {
  id: string;
  familyId: typeof FAMILY_ID;
  memberId: string;
  memberName: string;
  linkedUid?: string;
  deathDate: string;
  deathPlace?: string;
  causeOrNotes?: string;
  reportedByUid: string;
  reportedByName: string;
  status: 'pending' | 'confirmed' | 'rejected';
  reviewedByUid?: string;
  reviewedByName?: string;
  createdEventId?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PasswordSupportRequest {
  id: string;
  familyId: typeof FAMILY_ID;
  requesterUid: string;
  requesterName: string;
  requesterEmail: string;
  username?: string;
  reason: string;
  status: 'pending' | 'resolved';
  resolvedByUid?: string;
  resolvedByName?: string;
  adminNote?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TraditionalDisease {
  id: string;
  familyId: typeof FAMILY_ID;
  name: string;
  normalizedName: string;
  description?: string;
  createdBy: string;
  createdByName: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TraditionalRemedy {
  id: string;
  familyId: typeof FAMILY_ID;
  title: string;
  diseaseId?: string;
  diseaseName: string;
  ingredients: string;
  preparation: string;
  dosage: string;
  notes?: string;
  originOrSource?: string;
  photoUrl?: string;
  createdBy: string;
  authorName: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type NavSection =
  | 'inicio'
  | 'perfil'
  | 'redesocial'
  | 'familia'
  | 'membros'
  | 'caixa'
  | 'eventos'
  | 'historias'
  | 'receitas'
  | 'documentos'
  | 'comunicacoes'
  | 'definicoes';
