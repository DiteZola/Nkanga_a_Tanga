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

export const FIELD_LIMITS = {
  username: 40,
  fullName: 140,
  familyName: 80,
  branchName: 100,
  country: 80,
  provinceOrCity: 100,
  originVillage: 80,
  occupation: 120,
  biography: 1000,
  documentNumber: 40,
  phone: 40,
  email: 160,
  address: 240,
  title: 160,
  summary: 1500,
  notes: 400,
  postContent: 2000,
  commentText: 800,
} as const;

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
  country?: string;
  provinceOrCity?: string;
  phone?: string;
  address?: string;
  birthDate?: string;
  gender?: 'M' | 'F';
  documentType?: DocumentType;
  documentNumber?: string;
  photoUrl?: string;
  linkedMemberId?: string;
  approvedBy?: string;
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
  updatedAt?: unknown;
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
  content: string;
  imageUrl?: string;
  imageUrls?: string[];
  imageSizeBytes?: number;
  mentionedNames?: string[];
  mentionedMemberIds?: string[];
  mentionedUids?: string[];
  reactionsCount: number;
  commentsCount: number;
  approvedForHome: boolean;
  approvedForOfficialDoc: boolean;
  approvedBy?: string;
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
  fatherName?: string;
  motherName?: string;
  fatherVillage?: string;
  motherVillage?: string;
  residesInAngola: boolean;
  country: string;
  provinceOrCity: string;
  originVillage: string;
  occupation?: string;
  biography?: string;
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
  status: 'confirmed' | 'pending';
  notes?: string;
  eventId?: string;
  eventTitle?: string;
  loanId?: string;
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
  eventId?: string;
  eventTitle?: string;
  principalAOA: number;
  paidAmountAOA: number;
  remainingAmountAOA: number;
  date: string;
  dueDate?: string;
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

export interface FamilyEvent {
  id: string;
  familyId: typeof FAMILY_ID;
  title: string;
  eventType: EventType;
  date: string;
  location: string;
  isHistorical: boolean;
  approvedForPublic?: boolean;
  approvedForOfficialDoc?: boolean;
  summary: string;
  imageUrls?: string[];
  attendeesCount?: number;
  createdBy: string;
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

export interface SecurityAuditLog {
  id: string;
  familyId: typeof FAMILY_ID;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  action: string;
  targetId?: string;
  details: string;
  createdAt?: unknown;
}

export type NavSection =
  | 'inicio'
  | 'perfil'
  | 'redesocial'
  | 'familia'
  | 'membros'
  | 'caixa'
  | 'eventos'
  | 'documentos'
  | 'comunicacoes'
  | 'definicoes';
