import { FormEvent, Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { computeQcGradeLock, gradeLockMessage, isGradeAllowedByLock, QcGradeLock, QcStepFindings } from '../utils/qcGradeLock';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { DerivedCellFindings, PartIssueStatus } from '../components/CellInspectionStepper';
import { InteractivePartSchema } from '../components/InteractivePartSchema';
import { Me } from '../App';
import { useTabItem } from '../context/TabContext';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { CategoryPath } from '../components/CategoryPath';
import { LabelPrintModal, PrintableLabel, printLabelsDirectly } from '../components/LabelPrintModal';
import { QcCardModal } from '../components/QcCardModal';
import { playScanBeep as playBeep } from '../utils/scanSound';
import {
  PersonRef,
  QC_GRADE_DESC,
  QC_MAIN_GRADES,
  QC_RELEASE_DECISION_TR,
  QC_RELEASE_STATUS_TR,
  QC_SUB_GRADES,
  QC_TRANSFER_STATUS_TR,
  UNIT_STATUS_TR,
} from '../types';

interface StaffMember {
  id: string;
  fullName: string;
  roles: string[];
}

interface CandidateUnit {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  status: string;
  goodsReceivedAt: string | null;
  createdAt: string;
  categoryPath?: string[];
  location: { id: string; code: string; warehouse: { name: string; code: string | null } } | null;
  variant: {
    sku: string;
    product: { id: string; name: string; model: string | null };
    barcodes: { code: string }[];
  };
}

interface TransferGroupedRow {
  barcodeCode: string;
  productId: string;
  productName: string;
  categoryGroup: string;
  totalQty: number;
  releasedQty: number;
  remainingQty: number;
  lastReleasedAt: string | null;
  lastReleasedBy: PersonRef | null;
  lastReceivedBy: PersonRef | null;
}

interface TransferItemRow {
  id: string;
  unitId: string;
  erpSerial: string;
  barcodeCode: string;
  productId: string;
  productName: string;
  categoryPath: string[];
  unitStatus: string;
  qcGrade: string | null;
  qcNotes: string | null;
  qcStartedAt: string | null;
  qcStartedBy: PersonRef | null;
  qcCompletedAt: string | null;
  qcCompletedBy: PersonRef | null;
  release: {
    releaseId: string;
    releaseNo: string;
    status: string;
    decision: string;
    releasedAt: string;
    acceptedAt: string | null;
    releasedBy: PersonRef | null;
    receivedBy: PersonRef | null;
  } | null;
}

interface QcTransferRow {
  id: string;
  transferNo: string;
  status: string;
  handedOverAt: string;
  acceptedAt: string | null;
  note: string | null;
  handedOverBy: PersonRef | null;
  handedOverTo: PersonRef | null;
  acceptedBy: PersonRef | null;
  counts: {
    total: number;
    released: number;
    remaining: number;
    pendingRelease: number;
    qcPending: number;
    qcInProgress: number;
    awaitingRelease: number;
  };
  groupedRows: TransferGroupedRow[];
  items: TransferItemRow[];
}

interface QueueUnit {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  warrantyNumber?: string | null;
  warrantyRequired?: boolean;
  status: string;
  qcGrade: string | null;
  qcNotes: string | null;
  qcStartedAt: string | null;
  qcCompletedAt: string | null;
  qcStartedBy: PersonRef | null;
  qcCompletedBy: PersonRef | null;
  inspectorName?: string | null;
  createdAt: string;
  categoryPath?: string[];
  latestTransfer?: {
    id: string;
    transferNo: string;
    acceptedAt: string | null;
    handedOverByName?: string | null;
    acceptedByName?: string | null;
  } | null;
  pendingRelease?: {
    id: string;
    releaseNo: string;
    releasedByName?: string | null;
    receivedByName?: string | null;
  } | null;
  location: { id: string; code: string; warehouse: { name: string; code: string | null } } | null;
  variant: {
    sku: string;
    product: { id: string; name: string; model: string | null };
    barcodes: { code: string }[];
  };
}

interface ReassignVariantHit {
  variantId: string;
  sku: string;
  productId: string;
  productName: string;
  model: string | null;
  imageUrl: string | null;
  primaryBarcode: string;
  barcodes: string[];
}

interface QcReleaseItemRow {
  id: string;
  unitId: string;
  erpSerial: string;
  barcodeCode: string;
  productId: string;
  productName: string;
  categoryPath: string[];
  grade: string;
  notes: string | null;
  decision: string;
  issueDescription: string | null;
  externalVendor: string | null;
  unitStatus: string;
  transferNo: string | null;
}

interface QcReleaseRow {
  id: string;
  releaseNo: string;
  status: string;
  releasedAt: string;
  acceptedAt: string | null;
  note: string | null;
  releasedBy: PersonRef | null;
  receivedBy: PersonRef | null;
  acceptedBy: PersonRef | null;
  itemCount: number;
  items: QcReleaseItemRow[];
}

interface InspectionRow {
  id: string;
  grade: string | null;
  notes: string | null;
  startedAt: string;
  completedAt: string | null;
  isCorrection: boolean;
  correctionReason: string | null;
  inspectorName: string;
  transfer?: {
    transferNo: string;
    handedOverByName?: string | null;
    acceptedByName?: string | null;
    acceptedAt?: string | null;
  } | null;
  release?: {
    releaseNo: string;
    releasedByName?: string | null;
    acceptedByName?: string | null;
    acceptedAt?: string | null;
  } | null;
  unit: {
    id: string;
    erpSerial: string;
    barcodeCode: string | null;
    variant: {
      sku: string;
      product: { id: string; name: string };
      barcodes: { code: string }[];
    };
  };
}

interface CompleteRes {
  unit: QueueUnit;
  relabelRequired: boolean;
  labelPayload: PrintableLabel;
}

function fmt(iso?: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

interface QcRequestItem {
  id: string;
  requestNo: string;
  status: 'PENDING' | 'ACCEPTED' | 'NOT_AVAILABLE' | 'CANCELLED';
  requestedById: string;
  requestedByName: string;
  assignedWarehouseUserId: string | null;
  assignedWarehouseUserName: string | null;
  productId: string | null;
  variantId: string | null;
  barcodeCode: string | null;
  productName: string;
  requestedQty: number;
  note: string | null;
  responseNote: string | null;
  qcTransferId: string | null;
  respondedById: string | null;
  respondedByName: string | null;
  respondedAt: string | null;
  dismissedByRequester: boolean;
  availableCount: number;
  createdAt: string;
  updatedAt: string;
  product?: { id: string; name: string; model: string | null; imageUrl: string | null } | null;
  variant?: { id: string; name: string; sku: string } | null;
  qcTransfer?: { id: string; transferNo: string; status: string } | null;
}

type TabKey = 'handover' | 'requests' | 'inspect' | 'release' | 'history' | 'checkpoints' | 'spare-parts';

function countQcWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

const QC_NOTE_MAX_WORDS = 30;
const QC_NOTE_MAX_CHARS = 30;

/** Ana derece (A-E) seçimi; D ve E seçilince alt derece (D1-D5 / E1-E6) seçimi istenir. */
function QcGradeFields({
  value,
  onChange,
  idPrefix,
  lock,
}: {
  value: string;
  onChange: (grade: string) => void;
  idPrefix: string;
  /** Muayene bulgularından gelen derece kilidi (düzeltme ekranında yok) */
  lock?: QcGradeLock;
}) {
  const main = value.charAt(0);
  const subs = main === 'D' || main === 'E' ? QC_SUB_GRADES[main] : null;
  const exact = lock?.mode === 'EXACT';
  const allowed = (g: string) => !lock || isGradeAllowedByLock(lock, g);
  const mainAllowed = (g: string) => allowed(g) || (QC_SUB_GRADES[g as 'D' | 'E'] ?? []).some(allowed);
  return (
    <>
      <div className="field">
        <label htmlFor={`${idPrefix}-grade`}>Kalite Derecesi *{exact ? ' 🔒' : ''}</label>
        <select id={`${idPrefix}-grade`} value={main} disabled={exact} onChange={(e) => onChange(e.target.value)}>
          {QC_MAIN_GRADES.map((g) => (
            <option key={g} value={g} disabled={!mainAllowed(g)}>
              {g} — {QC_GRADE_DESC[g]}
            </option>
          ))}
        </select>
      </div>
      {subs && (
        <div className="field">
          <label htmlFor={`${idPrefix}-sub-grade`}>{main} Alt Derecesi *</label>
          <select
            id={`${idPrefix}-sub-grade`}
            value={subs.includes(value) ? value : ''}
            disabled={exact}
            onChange={(e) => onChange(e.target.value)}
          >
            <option value="" disabled>
              Alt derece seçin
            </option>
            {subs.map((g) => (
              <option key={g} value={g} disabled={!allowed(g)}>
                {g} — {QC_GRADE_DESC[g]}
              </option>
            ))}
          </select>
        </div>
      )}
    </>
  );
}

const SUB_GRADE_REQUIRED_MSG = 'D veya E derecesi için alt kalite derecesini seçin (ör. D1, E2).';

const CLIENT_WARRANTY_PATTERNS: RegExp[] = [
  /robot\s*s[üu]p[üu]rge/i,
  /roborock|dreame|roomba|viomi|ecovacs|deebot|vacuum[\s-]*mop/i,
  /mutfak|blender|mikser|air[\s-]*fryer|frit[öo]z|tost\s*makine|[çc]ay\s*makine|kettle|su\s*[ıi]s[ıi]t[ıi]c[ıi]|do[ğg]ray[ıi]c[ıi]|rondo|ekmek\s*k[ıi]zartma|waffle|f[ıi]r[ıi]n|mikrodalga|ocak|davlumbaz/i,
  /kahve\s*makine|espresso|t[üu]rk\s*kahvesi|filtre\s*kahve|kaps[üu]l\s*kahve|barista|delonghi|nespresso|tchibo|arzum\s*okka|karaca\s*hat[ıi]r/i,
  /bilgisayar|laptop|notebook|ultrabook|macbook|masa[üu]st[üu]|all[\s-]*in[\s-]*one|mini\s*pc|monit[öo]r|ekran\s*kart[ıi]|anakart|i[şs]lemci|\bimac\b|mac\s*mini|mac\s*studio|chromebook|thinkpad|ideapad|zenbook|vivobook|legion|victus|omen|pavilion|inspiron|latitude|\bxps\b|predator|\bpc\b/i,
];

function checkUnitWarrantyRequired(unit?: QueueUnit | null): boolean {
  if (!unit) return false;
  if (unit.warrantyRequired !== undefined) return Boolean(unit.warrantyRequired);
  const hay = [unit.variant.product.name, ...(unit.categoryPath ?? [])].join(' ');
  return CLIENT_WARRANTY_PATTERNS.some((rx) => rx.test(hay));
}

export function QualityControl({ me }: { me: Me }) {
  const qc = useQueryClient();
  const { isActive } = useTabItem();
  const { confirm, prompt } = useUiFeedback();
  const perms = new Set(me.permissions);
  const canHandover = perms.has('warehouse.handover') || perms.has('user.manage');
  const canWriteQc = perms.has('qc.write') || perms.has('user.manage');
  const canManageQc = perms.has('qc.manage') || perms.has('user.manage');

  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get('tab') as TabKey | null;

  const defaultTab: TabKey = canWriteQc && !canManageQc && !canHandover ? 'inspect' : canHandover && !canManageQc ? 'handover' : 'inspect';
  const [tab, setTab] = useState<TabKey>(urlTab && ['handover', 'requests', 'inspect', 'release', 'history'].includes(urlTab) ? urlTab : defaultTab);

  useEffect(() => {
    if (urlTab && ['handover', 'requests', 'inspect', 'release', 'history'].includes(urlTab)) {
      setTab(urlTab);
    }
  }, [urlTab]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);
  const [selectedCardSerial, setSelectedCardSerial] = useState<string | null>(null);

  // Tab: Ürün Talepleri State
  const [showNewReqModal, setShowNewReqModal] = useState(false);
  const [reqSearch, setReqSearch] = useState('');
  const [reqSearching, setReqSearching] = useState(false);
  const [reqSearchResults, setReqSearchResults] = useState<any[]>([]);
  const [reqSelectedProduct, setReqSelectedProduct] = useState<any | null>(null);
  const [reqProductName, setReqProductName] = useState('');
  const [reqBarcode, setReqBarcode] = useState('');
  const [reqQty, setReqQty] = useState(1);
  const [reqWarehouseUserId, setReqWarehouseUserId] = useState('');
  const [reqNote, setReqNote] = useState('');

  // Talep Karşılama (Depo Sorumlusu) Modal State
  const [respondingReq, setRespondingReq] = useState<QcRequestItem | null>(null);
  const [candUnitsForReq, setCandUnitsForReq] = useState<any[]>([]);
  const [selectedUnitIdsForReq, setSelectedUnitIdsForReq] = useState<string[]>([]);
  const [reqResponseNote, setReqResponseNote] = useState('');
  const [reqLoadingCand, setReqLoadingCand] = useState(false);

  const [reqStatusFilter, setReqStatusFilter] = useState<string>('ALL');

  // Tab 1: Depo → KK Teslim
  const [handoverSerial, setHandoverSerial] = useState('');
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>([]);
  const [handedOverToId, setHandedOverToId] = useState('');
  const [transferNote, setTransferNote] = useState('');
  const [expandedTransferId, setExpandedTransferId] = useState<string | null>(null);
  const [scannedAcceptMap, setScannedAcceptMap] = useState<Record<string, string[]>>({});
  const [acceptScanCode, setAcceptScanCode] = useState<Record<string, string>>({});
  const [returnSerialInput, setReturnSerialInput] = useState('');
  const [returnUnits, setReturnUnits] = useState<{ id: string; erpSerial: string }[]>([]);
  const [returnToUserId, setReturnToUserId] = useState('');
  const [returnScanMap, setReturnScanMap] = useState<Record<string, string[]>>({});
  const [returnAcceptInput, setReturnAcceptInput] = useState<Record<string, string>>({});
  const [cpTitle, setCpTitle] = useState('');
  const [cpCategoryId, setCpCategoryId] = useState('');
  const [cpBrandId, setCpBrandId] = useState('');
  const [cpRequired, setCpRequired] = useState(true);
  const [editingCpId, setEditingCpId] = useState<string | null>(null);
  const [cpAnswers, setCpAnswers] = useState<Record<string, boolean>>({});
  const [compatGroupName, setCompatGroupName] = useState('');
  const [cpSearch, setCpSearch] = useState('');
  const [spareSearch, setSpareSearch] = useState('');
  const [compatLinkPartId, setCompatLinkPartId] = useState<Record<string, string>>({});
  const [qcStep, setQcStep] = useState<1 | 2 | 3>(1);
  const [boxStatus, setBoxStatus] = useState<'INTACT' | 'DAMAGED' | 'MISSING' | null>(null);
  const [boxDamageLevel, setBoxDamageLevel] = useState<'MINIMAL' | 'MODERATE' | 'HEAVY' | null>(null);
  const [schemaPartStatuses, setSchemaPartStatuses] = useState<Record<string, PartIssueStatus>>({});
  const [missingSchemaPartIds, setMissingSchemaPartIds] = useState<string[]>([]);
  const [schemaProgress, setSchemaProgress] = useState<{ completed: number; total: number; allDone: boolean }>({
    completed: 0,
    total: 0,
    allDone: true,
  });
  const [scratchLevel, setScratchLevel] = useState<'LIGHT' | 'DEEP'>('LIGHT');
  const [missingFromStock, setMissingFromStock] = useState<boolean>(true);
  const [isE4Scrap, setIsE4Scrap] = useState<boolean>(false);
  const [usedConsumables, setUsedConsumables] = useState<Record<string, number>>({});
  const [newConsumable, setNewConsumable] = useState({ name: '', code: '', unit: 'ADET', quantity: 10 });
  const [assignConsumable, setAssignConsumable] = useState({ consumableId: '', targetUserId: '', quantity: 1 });
  const [qcTree, setQcTree] = useState({
    contentsComplete: true,
    missingPartNote: '',
    missingBlocksFunction: false,
    hasDamage: false,
    damagedPartNote: '',
    damageBlocksFunction: false,
    powersOn: true,
    functionsProperly: true,
  });

  const latestBoxRef = useRef<'INTACT' | 'DAMAGED' | 'MISSING' | null>(null);
  const latestBoxDamageRef = useRef<'MINIMAL' | 'MODERATE' | 'HEAVY' | null>(null);
  const latestStatusesRef = useRef<Record<string, PartIssueStatus>>({});
  const latestScratchRef = useRef<'LIGHT' | 'DEEP'>('LIGHT');
  const latestTreeRef = useRef(qcTree);
  const latestE4Ref = useRef(false);
  latestBoxRef.current = boxStatus;
  latestBoxDamageRef.current = boxDamageLevel;
  latestStatusesRef.current = schemaPartStatuses;
  latestScratchRef.current = scratchLevel;
  latestTreeRef.current = qcTree;
  latestE4Ref.current = isE4Scrap;

  // Tab 2: KK Elemanı Muayene
  const [scanSerial, setScanSerial] = useState('');
  const [activeUnit, setActiveUnit] = useState<QueueUnit | null>(null);
  const [grade, setGrade] = useState<string>('A');

  // Muayene adımlarındaki bulgulardan derece kilidi (sunucu da aynı kuralı uygular).
  const stepFindings = useMemo<QcStepFindings>(() => {
    const vals = Object.values(schemaPartStatuses);
    return {
      boxStatus,
      boxDamage: boxDamageLevel,
      scratch: vals.includes('SCRATCH') ? scratchLevel : 'NONE',
      damaged: vals.includes('DAMAGED') || vals.includes('CRACKED'),
      damageBlocksFunction: qcTree.damageBlocksFunction,
      missing: vals.includes('MISSING') || missingSchemaPartIds.length > 0,
      missingBlocksFunction: qcTree.missingBlocksFunction,
      powersOn: qcTree.powersOn,
      functionsProperly: qcTree.functionsProperly,
      e4Scrap: isE4Scrap,
    };
  }, [schemaPartStatuses, boxStatus, boxDamageLevel, scratchLevel, qcTree, missingSchemaPartIds, isE4Scrap]);
  const gradeLock = useMemo(() => computeQcGradeLock(stepFindings), [stepFindings]);
  const handleGradeChange = (next: string) => {
    if (!isGradeAllowedByLock(gradeLock, next)) {
      setError(gradeLockMessage(gradeLock));
      return;
    }
    setGrade(next);
  };
  const [notes, setNotes] = useState('');
  const [gradeChangeReason, setGradeChangeReason] = useState('');
  const [warrantyNumber, setWarrantyNumber] = useState('');

  // Tab 2: ERP Seri → Ürün / EAN / SKU Değiştirme Modalı
  const [reassignOpen, setReassignOpen] = useState(false);
  const [reassignQuery, setReassignQuery] = useState('');
  const [reassignSearching, setReassignSearching] = useState(false);
  const [reassignResults, setReassignResults] = useState<ReassignVariantHit[]>([]);
  const [selectedTargetVariant, setSelectedTargetVariant] = useState<ReassignVariantHit | null>(null);
  const [reassignReason, setReassignReason] = useState('');
  const [reassignBusy, setReassignBusy] = useState(false);

  // Tab 3: KK Yönetici Düzeltme & Depo Çıkış
  const [correctingUnit, setCorrectingUnit] = useState<QueueUnit | null>(null);
  const [corrGrade, setCorrGrade] = useState('A');
  const [corrNotes, setCorrNotes] = useState('');
  const [corrWarrantyNumber, setCorrWarrantyNumber] = useState('');
  const [corrReason, setCorrReason] = useState('');

  const [selectedReleaseIds, setSelectedReleaseIds] = useState<string[]>([]);
  const [releaseScanSerial, setReleaseScanSerial] = useState('');
  const [releaseDecisions, setReleaseDecisions] = useState<
    Record<string, { decision: string; issueDescription: string; externalVendor: string }>
  >({});
  const [receivedById, setReceivedById] = useState('');
  const [releaseNote, setReleaseNote] = useState('');

  const [expandedReleaseId, setExpandedReleaseId] = useState<string | null>(null);
  const [acceptOverrides, setAcceptOverrides] = useState<
    Record<string, { decision: string; issueDescription: string; externalVendor: string }>
  >({});

  const candidatesQ = useQuery({
    queryKey: ['qc-candidates'],
    queryFn: () => api<CandidateUnit[]>('/qc/transfers/candidates'),
    enabled: canHandover,
  });

  const transfersQ = useQuery({
    queryKey: ['qc-transfers'],
    queryFn: () => api<QcTransferRow[]>('/qc/transfers'),
  });

  const queueQ = useQuery({
    queryKey: ['qc-queue'],
    queryFn: () => api<QueueUnit[]>('/qc/queue'),
  });

  const releasesQ = useQuery({
    queryKey: ['qc-releases'],
    queryFn: () => api<QcReleaseRow[]>('/qc/releases'),
  });

  const inspQ = useQuery({
    queryKey: ['qc-inspections'],
    queryFn: () => api<InspectionRow[]>('/qc/inspections'),
    enabled: tab === 'history',
  });

  const qcManagersQ = useQuery({
    queryKey: ['staff-qc-manage'],
    queryFn: () => api<StaffMember[]>('/workflow/staff?permission=qc.manage'),
    enabled: canHandover,
  });

  const whManagersQ = useQuery({
    queryKey: ['staff-wh-handover'],
    queryFn: () => api<StaffMember[]>('/workflow/staff?permission=warehouse.handover'),
    enabled: canManageQc || canHandover || canWriteQc,
  });

  const returnsQ = useQuery({
    queryKey: ['qc-returns'],
    queryFn: () =>
      api<
        {
          id: string;
          transferNo: string;
          status: string;
          note: string | null;
          createdAt: string;
          acceptedAt: string | null;
          fromUserId?: string;
          toUserId?: string;
          fromName: string;
          toName: string;
          items: { unitId: string; erpSerial: string; productName: string; locationCode: string | null }[];
        }[]
      >('/qc/returns'),
    enabled: canManageQc || canHandover || canWriteQc,
  });

  const checkpointsQ = useQuery({
    queryKey: ['qc-checkpoints'],
    queryFn: () =>
      api<
        {
          id: string;
          title: string;
          productId?: string | null;
          categoryId: string | null;
          brandId: string | null;
          categoryName: string | null;
          brandName: string | null;
          inputType: string;
          isRequired: boolean;
          status?: string;
          isActive: boolean;
          sortOrder: number;
        }[]
      >('/qc/checkpoints'),
  });

  const categoriesQ = useQuery({
    queryKey: ['qc-categories-list'],
    queryFn: () => api<{ id: string; name: string }[]>('/catalog/categories'),
    enabled: canManageQc,
  });

  const brandsQ = useQuery({
    queryKey: ['qc-brands-list'],
    queryFn: () => api<{ id: string; name: string }[]>('/catalog/brands'),
    enabled: canManageQc,
  });

  const sparePartsQ = useQuery({
    queryKey: ['qc-spare-parts'],
    queryFn: () =>
      api<{
        stocks: {
          id: string;
          warehouseLocation: string;
          quantityAvailable: number;
          averageUnitValue?: number | string;
          schemaPart: {
            id: string;
            partCode: string;
            partName: string;
            schema: {
              product: {
                id: string;
                name: string;
                variants?: { sku: string; barcodes: { code: string }[] }[];
              };
            };
          };
        }[];
        deficiencies: {
          id: string;
          unitId: string;
          unitErpSerial?: string;
          totalAvailableStock?: number;
          status: string;
          createdAt: string;
          missingPart: {
            partCode: string;
            partName: string;
            stocks: { quantityAvailable: number }[];
            schema: {
              product: {
                id: string;
                name: string;
                variants?: { sku: string; barcodes: { code: string }[] }[];
              };
            };
          };
        }[];
        transactions: {
          id: string;
          transactionType: string;
          quantity: number;
          note: string | null;
          createdAt: string;
          schemaPart: { partCode: string; partName: string; schema: { product: { name: string } } };
        }[];
      }>('/qc/spare-parts'),
    enabled: tab === 'spare-parts',
  });

  const compatGroupsQ = useQuery({
    queryKey: ['qc-compat-groups'],
    queryFn: () =>
      api<
        {
          id: string;
          groupName: string;
          parts: { schemaPart: { id: string; partCode: string; partName: string; schema: { product: { name: string } } } }[];
        }[]
      >('/qc/compatibility-groups'),
    enabled: tab === 'spare-parts',
  });

  const activeProdIdForSchema = (activeUnit as any)?.productId ?? (activeUnit as any)?.variant?.product?.id ?? null;
  const activeSchemaQ = useQuery({
    queryKey: ['qc-product-schema', activeProdIdForSchema],
    queryFn: () => api<{ parts: { id: string; partCode: string; partName: string }[] } | null>(`/qc/schemas/product/${activeProdIdForSchema}`),
    enabled: Boolean(activeProdIdForSchema),
  });

  const myConsumablesQ = useQuery({
    queryKey: ['qc-my-consumables'],
    queryFn: () =>
      api<
        {
          id: string;
          consumableId: string;
          code: string;
          name: string;
          unit: string;
          quantityAvailable: number;
          lowStockThreshold: number;
        }[]
      >('/qc/consumables/my'),
  });

  const consumablesQ = useQuery({
    queryKey: ['qc-consumables'],
    queryFn: () =>
      api<{
        items: {
          id: string;
          code: string;
          name: string;
          unit: string;
          mainStockQty: number;
          lowStockThreshold: number;
          staffInventories: { id: string; userId: string; userName: string; quantityAvailable: number }[];
        }[];
        staffUsers: { id: string; fullName: string; email: string }[];
        transactions: {
          id: string;
          transactionType: string;
          quantity: number;
          userName: string | null;
          performedByName: string;
          note: string | null;
          createdAt: string;
          consumable: { code: string; name: string; unit: string };
        }[];
      }>('/qc/consumables'),
    enabled: tab === 'spare-parts',
  });

  const recomputeGradeFromSteps = (
    nextTree: typeof qcTree = latestTreeRef.current,
    nextBox: 'INTACT' | 'DAMAGED' | 'MISSING' | null = latestBoxRef.current,
    nextStatuses: Record<string, PartIssueStatus> = latestStatusesRef.current,
    nextScratch: 'LIGHT' | 'DEEP' = latestScratchRef.current,
    nextMissingStock: boolean = missingFromStock,
    nextBoxDamage: 'MINIMAL' | 'MODERATE' | 'HEAVY' | null = latestBoxDamageRef.current,
  ) => {
    void nextMissingStock;
    latestTreeRef.current = nextTree;
    latestBoxRef.current = nextBox;
    latestBoxDamageRef.current = nextBoxDamage;
    latestStatusesRef.current = nextStatuses;
    latestScratchRef.current = nextScratch;
    const vals = Object.values(nextStatuses);
    const hasScratch = vals.includes('SCRATCH');
    const hasDamaged = vals.includes('DAMAGED') || vals.includes('CRACKED');
    const hasMissing = vals.includes('MISSING');
    const syncedTree = {
      ...nextTree,
      contentsComplete: !hasMissing,
      hasDamage: hasDamaged || hasScratch,
    };
    latestTreeRef.current = syncedTree;
    setQcTree(syncedTree);
    const GRADE_RANK: Record<string, number> = {
      A: 1,
      B: 2,
      C: 3,
      D: 4,
      D2: 5,
      D3: 6,
      E: 7,
      E1: 8,
      E2: 9,
      E3: 10,
      E4: 11,
    };
    const candidates: string[] = ['A'];
    if (nextBox === 'DAMAGED') {
      if (nextBoxDamage === 'HEAVY') candidates.push('C');
      else if (nextBoxDamage === 'MINIMAL') candidates.push('A');
      else candidates.push('B');
    } else if (nextBox === 'MISSING') {
      candidates.push('D');
    }
    if (hasScratch) candidates.push(nextScratch === 'DEEP' ? 'D' : 'C');
    if (hasDamaged) candidates.push(syncedTree.damageBlocksFunction ? 'E2' : 'D2');
    if (hasMissing) candidates.push(syncedTree.missingBlocksFunction ? 'E3' : 'D3');
    if (!syncedTree.functionsProperly) candidates.push('E');
    if (!syncedTree.powersOn) candidates.push('E1');

    const worstGrade = candidates.reduce((worst, cur) =>
      (GRADE_RANK[cur] ?? 0) > (GRADE_RANK[worst] ?? 0) ? cur : worst,
      'A');
    setGrade(latestE4Ref.current ? 'E4' : worstGrade);
  };

  const handleToggleE4Scrap = (next: boolean) => {
    latestE4Ref.current = next;
    setIsE4Scrap(next);
    if (next) {
      if (latestBoxRef.current === null) {
        latestBoxRef.current = 'DAMAGED';
        latestBoxDamageRef.current = 'HEAVY';
        setBoxStatus('DAMAGED');
        setBoxDamageLevel('HEAVY');
      }
      setGrade('E4');
      setQcStep(2);
    } else {
      recomputeGradeFromSteps(
        latestTreeRef.current,
        latestBoxRef.current,
        latestStatusesRef.current,
        latestScratchRef.current,
        missingFromStock,
        latestBoxDamageRef.current,
      );
    }
  };

  const handleDerivedFindingsChange = (findings: DerivedCellFindings) => {
    const nextTree = {
      ...latestTreeRef.current,
      damageBlocksFunction: findings.damageBlocksFunction,
      missingBlocksFunction: findings.missingBlocksFunction,
    };
    setScratchLevel(findings.scratchLevel);
    recomputeGradeFromSteps(
      nextTree,
      latestBoxRef.current,
      latestStatusesRef.current,
      findings.scratchLevel,
      missingFromStock,
      latestBoxDamageRef.current,
    );
  };

  const applyTreeAndSuggestGrade = (nextTree: typeof qcTree) => {
    recomputeGradeFromSteps(nextTree);
  };

  const requestsQ = useQuery<QcRequestItem[]>({
    queryKey: ['qc-requests'],
    queryFn: () => api<QcRequestItem[]>('/qc/requests'),
    refetchInterval: isActive ? 15_000 : false,
  });

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['qc-candidates'] });
    qc.invalidateQueries({ queryKey: ['qc-transfers'] });
    qc.invalidateQueries({ queryKey: ['qc-queue'] });
    qc.invalidateQueries({ queryKey: ['qc-releases'] });
    qc.invalidateQueries({ queryKey: ['qc-requests'] });
    qc.invalidateQueries({ queryKey: ['qc-inspections'] });
    qc.invalidateQueries({ queryKey: ['qc-putaway'] });
    qc.invalidateQueries({ queryKey: ['my-tasks'] });
    qc.invalidateQueries({ queryKey: ['units'] });
    qc.invalidateQueries({ queryKey: ['service-tickets'] });
  };

  const searchProductsForReq = async (query: string) => {
    setReqSearch(query);
    if (!query.trim()) {
      setReqSearchResults([]);
      return;
    }
    setReqSearching(true);
    try {
      const res = await api<{ items: any[] }>(`/catalog/products?search=${encodeURIComponent(query.trim())}&limit=8`);
      setReqSearchResults(res.items ?? []);
    } catch {
      setReqSearchResults([]);
    } finally {
      setReqSearching(false);
    }
  };

  const handleCreateRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (!reqProductName.trim()) {
      setError('Lütfen talep edilecek ürün adını belirtin');
      return;
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api('/qc/requests', {
        method: 'POST',
        body: JSON.stringify({
          productId: reqSelectedProduct?.id || undefined,
          variantId: reqSelectedProduct?.variants?.[0]?.id || undefined,
          barcodeCode: reqBarcode.trim() || undefined,
          productName: reqProductName.trim(),
          requestedQty: Math.max(1, reqQty),
          assignedWarehouseUserId: reqWarehouseUserId || undefined,
          note: reqNote.trim() || undefined,
        }),
      });
      setShowNewReqModal(false);
      setReqSelectedProduct(null);
      setReqProductName('');
      setReqBarcode('');
      setReqQty(1);
      setReqWarehouseUserId('');
      setReqNote('');
      setSuccess('Ürün talebi başarıyla oluşturuldu ve depo yöneticisine iletildi');
      await requestsQ.refetch();
      await qc.invalidateQueries({ queryKey: ['my-tasks'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openRespondModal = async (req: QcRequestItem) => {
    setRespondingReq(req);
    setReqResponseNote('');
    setSelectedUnitIdsForReq([]);
    setReqLoadingCand(true);
    try {
      const res = await api<{ availableUnits: any[] }>(`/qc/requests/${req.id}/candidates`);
      setCandUnitsForReq(res.availableUnits ?? []);
      if (res.availableUnits && res.availableUnits.length > 0) {
        setSelectedUnitIdsForReq(res.availableUnits.slice(0, req.requestedQty).map((u) => u.id));
      }
    } catch {
      setCandUnitsForReq([]);
    } finally {
      setReqLoadingCand(false);
    }
  };

  const handleRespondRequest = async (decision: 'ACCEPT' | 'NOT_AVAILABLE') => {
    if (!respondingReq) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{ message: string }>(`/qc/requests/${respondingReq.id}/respond`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          unitIds: decision === 'ACCEPT' && selectedUnitIdsForReq.length > 0 ? selectedUnitIdsForReq : undefined,
          responseNote: reqResponseNote.trim() || undefined,
        }),
      });
      setRespondingReq(null);
      setSuccess(res.message);
      await requestsQ.refetch();
      await transfersQ.refetch();
      await candidatesQ.refetch();
      await qc.invalidateQueries({ queryKey: ['my-tasks'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDismissReqAlert = async (id: string) => {
    setBusy(true);
    setError('');
    try {
      await api(`/qc/requests/${id}/dismiss`, { method: 'POST' });
      await requestsQ.refetch();
      await qc.invalidateQueries({ queryKey: ['my-tasks'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCancelReq = async (id: string) => {
    const ok = await confirm({
      title: 'Ürün Talebini İptal Et',
      message: 'Bu ürün talebini iptal etmek istediğinize emin misiniz?',
      confirmLabel: 'Talebi İptal Et',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError('');
    try {
      await api(`/qc/requests/${id}/cancel`, { method: 'POST' });
      await requestsQ.refetch();
      await qc.invalidateQueries({ queryKey: ['my-tasks'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // ── Tab 1 Handlers ──
  const addCandidateBySerial = (e: FormEvent) => {
    e.preventDefault();
    const clean = handoverSerial.trim();
    if (!clean) return;
    setError('');
    const found = candidatesQ.data?.find((u) => u.erpSerial.trim() === clean);
    if (!found) {
      playBeep(false);
      setError(`İç Kabul deposunda bu ERP seri numarası bulunamadı: ${clean}`);
      return;
    }
    if (selectedCandidateIds.includes(found.id)) {
      playBeep(false);
      setError(`${clean} zaten teslim listesinde seçili.`);
      setHandoverSerial('');
      return;
    }
    playBeep(true);
    setSelectedCandidateIds((prev) => [found.id, ...prev]);
    setHandoverSerial('');
  };

  const toggleCandidate = (id: string) => {
    setSelectedCandidateIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const submitTransfer = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedCandidateIds.length === 0 || !handedOverToId) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{ transferNo: string }>('/qc/transfers', {
        method: 'POST',
        body: JSON.stringify({
          handedOverToId,
          unitIds: selectedCandidateIds,
          note: transferNote || undefined,
        }),
      });
      setSelectedCandidateIds([]);
      setTransferNote('');
      setSuccess(`${res.transferNo} numaralı KK teslim fişi oluşturuldu. KK Yöneticisinin onayı bekleniyor.`);
      invalidateAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptTransfer = async (t: QcTransferRow) => {
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api(`/qc/transfers/${t.id}/accept`, { method: 'POST' });
      setSuccess(`${t.transferNo} teslim fişi onaylandı. ${t.counts.total} cihaz QC kuyruğuna alındı.`);
      invalidateAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCancelTransfer = async (t: QcTransferRow) => {
    setBusy(true);
    setError('');
    try {
      await api(`/qc/transfers/${t.id}/cancel`, { method: 'POST' });
      setSuccess(`${t.transferNo} teslim fişi iptal edildi.`);
      invalidateAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // ── Tab 2 Handlers (KK Elemanı) ──
  const startInspection = async (serial: string) => {
    if (!serial.trim()) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const unit = await api<QueueUnit>('/qc/scan', {
        method: 'POST',
        body: JSON.stringify({ erpSerial: serial.trim() }),
      });
      playBeep(true);
      setActiveUnit(unit);
      setQcStep(1);
      setBoxStatus(null);
      setBoxDamageLevel(null);
      setSchemaPartStatuses({});
      setMissingSchemaPartIds([]);
      setSchemaProgress({ completed: 0, total: 0, allDone: true });
      setScratchLevel('LIGHT');
      setIsE4Scrap(false);
      setQcTree({
        contentsComplete: true,
        missingPartNote: '',
        missingBlocksFunction: false,
        hasDamage: false,
        damagedPartNote: '',
        damageBlocksFunction: false,
        powersOn: true,
        functionsProperly: true,
      });
      setGrade(unit.qcGrade || 'A');
      setNotes(unit.qcNotes || '');
      setGradeChangeReason('');
      setWarrantyNumber(unit.warrantyNumber || '');
      setScanSerial('');
      invalidateAll();
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleComplete = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeUnit) return;
    if (boxStatus === null) {
      setQcStep(1);
      setError('Lütfen 1. Adımda kutunun durumunu seçin.');
      return;
    }
    if (boxStatus === 'DAMAGED' && boxDamageLevel === null) {
      setQcStep(1);
      setError('Lütfen 1. Adımda kutu hasar seviyesini seçin.');
      return;
    }
    if (!schemaProgress.allDone) {
      setQcStep(2);
      const remaining = Math.max(1, schemaProgress.total - schemaProgress.completed);
      setError(`2. Adımda henüz incelenmemiş ${remaining} hücre bulunuyor. Tüm hücreleri tamamlamadan QC kaydı yapılamaz.`);
      return;
    }
    const trimmedNotes = notes.trim();
    if (grade === 'D' || grade === 'E') {
      setError(SUB_GRADE_REQUIRED_MSG);
      return;
    }
    if (!trimmedNotes) {
      setError('Açıklama girilmesi zorunludur.');
      return;
    }
    if (trimmedNotes.length > QC_NOTE_MAX_CHARS) {
      setError(`Açıklama en fazla ${QC_NOTE_MAX_CHARS} karakter olabilir (şu an: ${trimmedNotes.length} karakter).`);
      return;
    }
    const gradeChanged = Boolean(activeUnit.qcGrade) && grade !== activeUnit.qcGrade;
    if (gradeChanged && !gradeChangeReason.trim()) {
      setError(`Derece ${activeUnit.qcGrade} → ${grade} olarak değiştiriliyor. Derece değişikliği gerekçesini girin.`);
      return;
    }
    const wReq = checkUnitWarrantyRequired(activeUnit);
    if (wReq && !warrantyNumber.trim()) {
      setError('Bu ürün grubu için garanti numarası girilmesi zorunludur (Robot Süpürge, Mutfak, Kahve/Espresso Makinesi, PC).');
      return;
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const unitProdId = (activeUnit as any)?.productId ?? (activeUnit as any)?.variant?.product?.id ?? null;
      const unitCatId = (activeUnit as any)?.categoryId ?? (activeUnit as any)?.variant?.product?.categoryId ?? null;
      const unitBrandId = (activeUnit as any)?.brandId ?? (activeUnit as any)?.variant?.product?.brandId ?? null;
      const matchingCheckpoints = (checkpointsQ.data ?? [])
        .filter((c) => {
          if (!c.isActive) return false;
          if (c.productId && c.productId !== unitProdId) return false;
          if (c.categoryId && unitCatId && c.categoryId !== unitCatId) return false;
          if (c.categoryId && !unitCatId) return false;
          if (c.brandId && unitBrandId && c.brandId !== unitBrandId) return false;
          if (c.brandId && !unitBrandId) return false;
          return true;
        })
        .map((c) => ({
          templateId: c.id,
          label: c.title,
          passed: cpAnswers[c.id] ?? true,
        }));

      const treeCheckpoints = [
        {
          label: `Kutu durumu: ${
            boxStatus === 'INTACT'
              ? 'Kutu Sıfır'
              : boxStatus === 'MISSING'
                ? 'Kutu Yok (D)'
                : `Kutu Hasarlı (${
                    boxDamageLevel === 'MINIMAL'
                      ? 'Çok Az - A'
                      : boxDamageLevel === 'HEAVY'
                        ? 'Ağır - C'
                        : 'Orta - B'
                  })`
          }`,
          passed: boxStatus === 'INTACT' || (boxStatus === 'DAMAGED' && boxDamageLevel === 'MINIMAL'),
        },
        {
          label: `Kutu içeriği tam mı?${!qcTree.contentsComplete ? ` (Eksik: ${qcTree.missingPartNote || '-'} | İşlevi engelliyor mu: ${qcTree.missingBlocksFunction ? 'Evet' : 'Hayır'})` : ''}`,
          passed: qcTree.contentsComplete,
        },
        {
          label: `Kırık / eksik / çizik var mı?${qcTree.hasDamage ? ` (Hasarlı: ${qcTree.damagedPartNote || '-'} | İşlevi engelliyor mu: ${qcTree.damageBlocksFunction ? 'Evet' : 'Hayır'})` : ''}`,
          passed: !qcTree.hasDamage,
        },
        { label: 'Ürün elektrik alıyor mu?', passed: qcTree.powersOn },
        { label: 'Ürün işlevini yerine getiriyor mu?', passed: qcTree.functionsProperly },
      ];

      const res = await api<CompleteRes>(`/qc/units/${activeUnit.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          grade,
          stepFindings,
          notes: trimmedNotes,
          ...(Boolean(activeUnit.qcGrade) && grade !== activeUnit.qcGrade
            ? { gradeChangeReason: gradeChangeReason.trim() }
            : {}),
          warrantyNumber: warrantyNumber.trim() || undefined,
          missingSchemaPartIds: missingSchemaPartIds.length > 0 ? missingSchemaPartIds : undefined,
          checkpoints: [...treeCheckpoints, ...matchingCheckpoints],
        }),
      });
      const usedItems = Object.entries(usedConsumables)
        .filter(([, q]) => q > 0)
        .map(([consumableId, quantity]) => ({ consumableId, quantity }));
      if (usedItems.length > 0) {
        await api('/qc/consumables/use', {
          method: 'POST',
          body: JSON.stringify({ unitId: activeUnit.id, items: usedItems }),
        });
        setUsedConsumables({});
        qc.invalidateQueries({ queryKey: ['qc-my-consumables'] });
        qc.invalidateQueries({ queryKey: ['qc-consumables'] });
      }
      setActiveUnit(null);
      setWarrantyNumber('');
      setSuccess(
        `${res.labelPayload.erpSerial} (${res.labelPayload.productName}) için Derece ${grade} kaydedildi. KK Yöneticisi çıkış onayı bekliyor.`,
      );
      invalidateAll();
      printLabelsDirectly([res.labelPayload]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openReassignModal = () => {
    setReassignOpen(true);
    setReassignQuery('');
    setReassignResults([]);
    setSelectedTargetVariant(null);
    setReassignReason('');
  };

  const searchReassignVariants = async (queryText: string) => {
    setReassignQuery(queryText);
    const trimmed = queryText.trim();
    if (trimmed.length < 2) {
      setReassignResults([]);
      return;
    }
    setReassignSearching(true);
    try {
      const hits = await api<ReassignVariantHit[]>(
        `/qc/variants/search?q=${encodeURIComponent(trimmed)}`,
      );
      setReassignResults(hits);
      // Tam barkod/SKU eşleşmesi tek sonuç döndürdüyse otomatik seç
      if (
        hits.length === 1 &&
        (hits[0].primaryBarcode.toLowerCase() === trimmed.toLowerCase() ||
          hits[0].sku.toLowerCase() === trimmed.toLowerCase() ||
          hits[0].barcodes.some((b) => b.toLowerCase() === trimmed.toLowerCase()))
      ) {
        setSelectedTargetVariant(hits[0]);
      }
    } catch {
      setReassignResults([]);
    } finally {
      setReassignSearching(false);
    }
  };

  const submitReassignVariant = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeUnit) return;
    const reason = reassignReason.trim();
    if (reason.length < 5) {
      setError('Ürün / EAN / SKU değişikliği için en az 5 karakterlik zorunlu yorum girilmelidir.');
      return;
    }
    const targetCode = reassignQuery.trim();
    if (!selectedTargetVariant && targetCode.length < 2) {
      setError('Lütfen katalogdan yeni ürünü seçin veya geçerli bir EAN / SKU okutun.');
      return;
    }
    setReassignBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{
        unit: QueueUnit;
        changeNote: string;
        labelPayload: PrintableLabel;
      }>(`/qc/units/${activeUnit.id}/reassign-variant`, {
        method: 'POST',
        body: JSON.stringify({
          ...(selectedTargetVariant ? { targetVariantId: selectedTargetVariant.variantId } : { targetCode }),
          reason,
        }),
      });
      setActiveUnit(res.unit);
      setReassignOpen(false);
      setSuccess(`✓ ${res.unit.erpSerial} seri numarasının ürün/barkod eşleşmesi güncellendi: ${res.unit.variant.product.name} (${res.labelPayload.barcodeCode})`);
      invalidateAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setReassignBusy(false);
    }
  };

  // ── Tab 3 Handlers (KK Yönetici & Depo Çıkış) ──
  const openCorrect = (u: QueueUnit) => {
    setCorrectingUnit(u);
    setCorrGrade(u.qcGrade || 'A');
    setCorrNotes(u.qcNotes || '');
    setCorrWarrantyNumber(u.warrantyNumber || '');
    setCorrReason('');
    setError('');
  };

  const submitCorrection = async (e: FormEvent) => {
    e.preventDefault();
    if (!correctingUnit) return;
    const trimmedNotes = corrNotes.trim();
    const wc = countQcWords(trimmedNotes);
    if (corrGrade === 'D' || corrGrade === 'E') {
      setError(SUB_GRADE_REQUIRED_MSG);
      return;
    }
    if (!trimmedNotes) {
      setError('Kalite kontrol yorumu girilmesi zorunludur.');
      return;
    }
    if (wc > QC_NOTE_MAX_WORDS) {
      setError(`Kalite kontrol yorumu en fazla ${QC_NOTE_MAX_WORDS} kelime olabilir (şu an: ${wc} kelime).`);
      return;
    }
    if (corrGrade !== correctingUnit.qcGrade && !corrReason.trim()) {
      setError('Derece değiştiriliyor. Düzeltme gerekçesini girmelisiniz.');
      return;
    }
    const wReq = checkUnitWarrantyRequired(correctingUnit);
    if (wReq && !corrWarrantyNumber.trim()) {
      setError('Bu ürün grubu için garanti numarası girilmesi zorunludur.');
      return;
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{ gradeChanged: boolean; labelPayload: PrintableLabel }>(
        `/qc/units/${correctingUnit.id}/correct`,
        {
          method: 'POST',
          body: JSON.stringify({
            grade: corrGrade,
            notes: trimmedNotes,
            warrantyNumber: corrWarrantyNumber.trim() || undefined,
            correctionReason: corrReason.trim() || undefined,
          }),
        },
      );
      setCorrectingUnit(null);
      setSuccess(
        `${res.labelPayload.erpSerial} için düzeltme kaydı eklendi (Derece: ${corrGrade}). Eski muayene kaydı korundu.`,
      );
      invalidateAll();
      if (res.gradeChanged) {
        printLabelsDirectly([res.labelPayload]);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleReleaseUnit = (id: string) => {
    setSelectedReleaseIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const getDecision = (unitId: string) =>
    releaseDecisions[unitId] ?? { decision: 'PUTAWAY', issueDescription: '', externalVendor: '' };

  const setDecisionField = (
    unitId: string,
    patch: Partial<{ decision: string; issueDescription: string; externalVendor: string }>,
  ) => {
    setReleaseDecisions((prev) => ({
      ...prev,
      [unitId]: { ...getDecision(unitId), ...patch },
    }));
  };

  const submitRelease = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedReleaseIds.length === 0 || !receivedById) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{ releaseNo: string }>('/qc/releases', {
        method: 'POST',
        body: JSON.stringify({
          receivedById,
          note: releaseNote || undefined,
          items: selectedReleaseIds.map((unitId) => {
            const d = getDecision(unitId);
            return {
              unitId,
              decision: d.decision,
              issueDescription: d.issueDescription || undefined,
              externalVendor: d.externalVendor || undefined,
            };
          }),
        }),
      });
      setSelectedReleaseIds([]);
      setReleaseNote('');
      setSuccess(`${res.releaseNo} numaralı çıkış fişi oluşturuldu. Depo Yöneticisinin onayı bekleniyor.`);
      invalidateAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const addReleaseBySerial = (e: FormEvent) => {
    e.preventDefault();
    const clean = releaseScanSerial.trim().toUpperCase();
    if (!clean) return;
    setError('');
    setSuccess('');

    const found = releasableUnits.find(
      (u) =>
        u.erpSerial.trim().toUpperCase() === clean ||
        u.barcodeCode?.trim().toUpperCase() === clean ||
        u.variant.barcodes.some((b) => b.code.trim().toUpperCase() === clean),
    );

    if (!found) {
      playBeep(false);
      setError(`Çıkış bekleyen cihazlar arasında bu seri/barkod bulunamadı: "${clean}"`);
      return;
    }

    playBeep(true);
    if (!selectedReleaseIds.includes(found.id)) {
      setSelectedReleaseIds((prev) => [found.id, ...prev]);
      setSuccess(`✓ ${found.erpSerial} (${found.variant.product.name}) çıkış fişi listesine eklendi.`);
    } else {
      setSuccess(`ℹ️ ${found.erpSerial} zaten seçili.`);
    }
    setReleaseScanSerial('');
  };

  const printSelectedReleaseLabels = () => {
    const unitsToPrint = awaitingReleaseQueue.filter((u) => selectedReleaseIds.includes(u.id));
    if (unitsToPrint.length === 0) return;
    setPrintLabels(
      unitsToPrint.map((u) => ({
        unitId: u.id,
        erpSerial: u.erpSerial,
        barcodeCode: u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku,
        productName: u.variant.product.name,
        grade: u.qcGrade ?? undefined,
      })),
    );
  };

  const handleAcceptRelease = async (rel: QcReleaseRow) => {
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const decisions = rel.items
        .filter((i) => acceptOverrides[i.unitId])
        .map((i) => ({
          unitId: i.unitId,
          decision: acceptOverrides[i.unitId].decision,
          issueDescription: acceptOverrides[i.unitId].issueDescription || undefined,
          externalVendor: acceptOverrides[i.unitId].externalVendor || undefined,
        }));
      await api(`/qc/releases/${rel.id}/accept`, {
        method: 'POST',
        body: JSON.stringify({ decisions: decisions.length > 0 ? decisions : undefined }),
      });
      setSuccess(`${rel.releaseNo} çıkış fişi onaylandı. Cihazlar rafa yerleştirme / servis kuyruğuna aktarıldı.`);
      invalidateAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptReturn = async (r: { id: string; transferNo: string }) => {
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api(`/qc/returns/${r.id}/accept`, { method: 'POST' });
      playBeep(true);
      setReturnScanMap((prev) => {
        const next = { ...prev };
        delete next[r.id];
        return next;
      });
      setSuccess(`✓ ${r.transferNo} iade fişindeki tüm ürünler okutuldu ve İç Kabul Deposuna (STAGING) geri alındı!`);
      qc.invalidateQueries({ queryKey: ['qc-returns'] });
      qc.invalidateQueries({ queryKey: ['qc-staff-holdings'] });
      invalidateAll();
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRelease = async (rel: QcReleaseRow) => {
    setBusy(true);
    setError('');
    try {
      await api(`/qc/releases/${rel.id}/cancel`, { method: 'POST' });
      setSuccess(`${rel.releaseNo} çıkış fişi iptal edildi.`);
      invalidateAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const inspectingQueue = useMemo(
    () => (queueQ.data ?? []).filter((u) => u.status === 'QC_PENDING' || u.status === 'QC_IN_PROGRESS'),
    [queueQ.data],
  );
  const awaitingReleaseQueue = useMemo(
    () => (queueQ.data ?? []).filter((u) => u.status === 'QC_DONE_AWAITING_RELEASE'),
    [queueQ.data],
  );
  const releasableUnits = useMemo(
    () => awaitingReleaseQueue.filter((u) => !u.pendingRelease),
    [awaitingReleaseQueue],
  );

  const pendingTransfersCount = (transfersQ.data ?? []).filter((t) => t.status === 'PENDING_ACCEPTANCE').length;
  const pendingReleasesCount = (releasesQ.data ?? []).filter((r) => r.status === 'PENDING_ACCEPTANCE').length;
  const pendingRequestsCount = (requestsQ.data ?? []).filter((r) => r.status === 'PENDING').length;
  const notAvailableRequestsCount = (requestsQ.data ?? []).filter(
    (r) => r.status === 'NOT_AVAILABLE' && !r.dismissedByRequester,
  ).length;

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Kalite Kontrol (QC) &amp; Teslim Zinciri</h1>
          <p className="page-subtitle">
            Depo Yöneticisi → KK Yöneticisi teslim fişi, KK elemanı ERP seri okutarak teslim alma saati + kalite derecesi &amp; yorum etiketi, kısmi/tam depo çıkışı.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Link to="/depolar">
            <button>Depolar &amp; Rafa Yerleştir →</button>
          </Link>
          <Link to="/teknik-servis">
            <button>Teknik Servis</button>
          </Link>
        </div>
      </div>

      {/* Sekme Çubuğu */}
      <div className="card" style={{ padding: '10px 14px', marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className={tab === 'handover' ? 'primary' : ''} onClick={() => setTab('handover')}>
            1. Depo → KK Teslim (Giriş)
            {pendingTransfersCount > 0 && <span className="nav-badge" style={{ marginLeft: 6 }}>{pendingTransfersCount}</span>}
          </button>
          <button className={tab === 'inspect' ? 'primary' : ''} onClick={() => setTab('inspect')}>
            2. KK Muayene (Eleman)
            {inspectingQueue.length > 0 && <span className="nav-badge" style={{ marginLeft: 6 }}>{inspectingQueue.length}</span>}
          </button>
          <button className={tab === 'release' ? 'primary' : ''} onClick={() => setTab('release')}>
            3. KK Yönetici &amp; Depoya Çıkış
            {awaitingReleaseQueue.length + pendingReleasesCount > 0 && (
              <span className="nav-badge" style={{ marginLeft: 6 }}>{awaitingReleaseQueue.length + pendingReleasesCount}</span>
            )}
          </button>
          <button className={tab === 'history' ? 'primary' : ''} onClick={() => setTab('history')}>
            4. Muayene Geçmişi
          </button>
          <button className={tab === 'requests' ? 'primary' : ''} onClick={() => setTab('requests')}>
            5. 📦 Depo Ürün Talepleri (KK ↔ Depo)
            {pendingRequestsCount + notAvailableRequestsCount > 0 && (
              <span
                className="nav-badge"
                style={{
                  marginLeft: 6,
                  backgroundColor: notAvailableRequestsCount > 0 ? '#ef4444' : undefined,
                  color: '#fff',
                }}
              >
                {pendingRequestsCount + notAvailableRequestsCount}
              </span>
            )}
          </button>
          <button className={tab === 'spare-parts' ? 'primary' : ''} onClick={() => setTab('spare-parts')}>
            8. ♻️ Sarf Parça &amp; Eksik Bekleyenler
          </button>
        </div>
      </div>

      {error && <div className="error">{error}</div>}
      {success && <div className="success">{success}</div>}

      {/* ═══════════════ TAB 1: DEPO -> KK TESLİM (GİRİŞ) ═══════════════ */}
      {tab === 'handover' && (
        <>
          {canHandover && (
            <div className="card flush">
              <div className="card-header">
                <h2>Depo Yöneticisi → KK Yöneticisi Teslim Fişi Oluştur</h2>
                <span className="badge neutral">{selectedCandidateIds.length} cihaz seçili</span>
              </div>
              <div style={{ padding: '16px 20px' }}>
                <form onSubmit={addCandidateBySerial} className="toolbar" style={{ marginBottom: 14 }}>
                  <input
                    placeholder="ERP Seri No okutarak teslim listesine ekle (ör. 1000000001)…"
                    value={handoverSerial}
                    onChange={(e) => setHandoverSerial(e.target.value)}
                    style={{ flex: 1, fontSize: 14, padding: '8px 12px' }}
                  />
                  <button type="submit" disabled={!handoverSerial.trim()}>
                    Listeye Ekle
                  </button>
                </form>

                <form onSubmit={submitTransfer} className="row" style={{ alignItems: 'flex-end', marginBottom: 14 }}>
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Teslim Alan (KK Yöneticisi) *</label>
                    <select value={handedOverToId} onChange={(e) => setHandedOverToId(e.target.value)} required>
                      <option value="">KK Yöneticisi seçin…</option>
                      {qcManagersQ.data?.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.fullName} ({s.roles.join(', ')})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Teslim Notu (Opsiyonel)</label>
                    <input
                      value={transferNote}
                      onChange={(e) => setTransferNote(e.target.value)}
                      placeholder="Örn. PC grubu günlük KK teslimi…"
                    />
                  </div>
                  <div>
                    <button
                      className="primary"
                      disabled={busy || selectedCandidateIds.length === 0 || !handedOverToId}
                    >
                      KK Yöneticisine Teslim Et ({selectedCandidateIds.length})
                    </button>
                  </div>
                </form>

                <div style={{ maxHeight: 280, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: 34 }}>
                          <input
                            type="checkbox"
                            checked={
                              (candidatesQ.data?.length ?? 0) > 0 &&
                              selectedCandidateIds.length === (candidatesQ.data?.length ?? 0)
                            }
                            onChange={(e) =>
                              setSelectedCandidateIds(
                                e.target.checked ? (candidatesQ.data ?? []).map((u) => u.id) : [],
                              )
                            }
                          />
                        </th>
                        <th>ERP Seri</th>
                        <th>Ürün &amp; Kategori</th>
                        <th>Barkod</th>
                        <th>Konum</th>
                        <th>İç Kabul Saati</th>
                      </tr>
                    </thead>
                    <tbody>
                      {candidatesQ.data?.map((u) => (
                        <tr key={u.id}>
                          <td>
                            <input
                              type="checkbox"
                              checked={selectedCandidateIds.includes(u.id)}
                              onChange={() => toggleCandidate(u.id)}
                            />
                          </td>
                          <td><span className="code-pill">{u.erpSerial}</span></td>
                          <td>
                            <Link to={`/urunler/${u.variant.product.id}`}>{u.variant.product.name}</Link>
                            {u.categoryPath && u.categoryPath.length > 0 && (
                              <CategoryPath categoryPath={u.categoryPath} style={{ marginTop: 2 }} />
                            )}
                          </td>
                          <td><span className="code-pill">{u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku}</span></td>
                          <td>{u.location ? `${u.location.warehouse.code ?? u.location.warehouse.name} / ${u.location.code}` : '—'}</td>
                          <td className="muted" style={{ fontSize: 12 }}>{fmt(u.goodsReceivedAt ?? u.createdAt)}</td>
                        </tr>
                      ))}
                      {!candidatesQ.isLoading && (candidatesQ.data?.length ?? 0) === 0 && (
                        <tr>
                          <td colSpan={6} className="muted">
                            Teslime hazır cihaz yok (İç Kabul Deposunda bekleyen cihaz bulunmuyor).
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Teslim Fişleri Defteri (Google Sheets Kalite Kontrol Ürün Giriş-Çıkış eşleniği) */}
          <div className="card flush">
            <div className="card-header">
              <h2>Kalite Kontrol Ürün Giriş-Çıkış Fişleri</h2>
              <span className="muted" style={{ fontSize: 12.5 }}>
                Her fişin Teslim Adet / Çıkış Yapılan / KALAN özeti ve seri bazlı detayı
              </span>
            </div>
            <div style={{ overflowX: 'auto', width: '100%' }}>
              <table style={{ minWidth: 860 }}>
                <thead>
                  <tr>
                    <th>Fiş No</th>
                    <th>Teslim Tarihi &amp; Saati</th>
                    <th>Teslim Eden</th>
                    <th>Teslim Alan</th>
                    <th>Durum</th>
                    <th>Adet</th>
                    <th>Teslim Adet (Çıkan)</th>
                    <th>KALAN</th>
                    <th>İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {transfersQ.data?.map((t) => {
                    const isExpanded = expandedTransferId === t.id;
                    return (
                      <Fragment key={t.id}>
                        <tr>
                          <td><span className="code-pill">{t.transferNo}</span></td>
                          <td className="muted" style={{ fontSize: 12.5 }}>{fmt(t.handedOverAt)}</td>
                          <td><strong>{t.handedOverBy?.name ?? '—'}</strong></td>
                          <td><strong>{t.handedOverTo?.name ?? '—'}</strong></td>
                          <td>
                            <span
                              className={`badge ${t.status === 'ACCEPTED' ? 'ACTIVE' : t.status === 'PENDING_ACCEPTANCE' ? 'DRAFT' : 'neutral'
                                }`}
                            >
                              {QC_TRANSFER_STATUS_TR[t.status] ?? t.status}
                            </span>
                          </td>
                          <td><strong>{t.counts.total}</strong></td>
                          <td>{t.counts.released}</td>
                          <td>
                            <span
                              className="badge"
                              style={{
                                background: t.counts.remaining > 0 ? '#fee2e2' : '#dcfce7',
                                color: t.counts.remaining > 0 ? '#991b1b' : '#166534',
                                fontWeight: 700,
                              }}
                            >
                              {t.counts.remaining}
                            </span>
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="sm"
                                onClick={() => setExpandedTransferId(isExpanded ? null : t.id)}
                              >
                                {isExpanded ? 'Gizle' : 'Detay'}
                              </button>
                              {t.status === 'PENDING_ACCEPTANCE' && canManageQc && (
                                <button
                                  type="button"
                                  className="sm primary"
                                  disabled={busy || (scannedAcceptMap[t.id]?.length ?? 0) < t.items.length}
                                  title={
                                    (scannedAcceptMap[t.id]?.length ?? 0) < t.items.length
                                      ? `Teslim almak için önce fişteki tüm ürünleri okutun (${scannedAcceptMap[t.id]?.length ?? 0}/${t.items.length})`
                                      : 'Tüm ürünler okutuldu, teslim alabilirsiniz'
                                  }
                                  onClick={() => handleAcceptTransfer(t)}
                                >
                                  Teslim Aldım ({scannedAcceptMap[t.id]?.length ?? 0}/{t.items.length})
                                </button>
                              )}
                              {t.status === 'PENDING_ACCEPTANCE' && canHandover && (
                                <button
                                  type="button"
                                  className="sm"
                                  disabled={busy}
                                  onClick={() => handleCancelTransfer(t)}
                                >
                                  İptal
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr key={`${t.id}-detail`}>
                            <td colSpan={9} style={{ background: '#f8fafc', padding: '14px 18px' }}>
                              {t.status === 'PENDING_ACCEPTANCE' && canManageQc && (
                                <div
                                  style={{
                                    marginBottom: 14,
                                    padding: '10px 12px',
                                    borderRadius: 8,
                                    border: '1.5px solid #0284c7',
                                    background: 'rgba(2, 132, 199, 0.06)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 10,
                                    flexWrap: 'wrap',
                                  }}
                                >
                                  <div style={{ fontSize: 12.5 }}>
                                    <strong>📦 Teslim Alma Okutması:</strong> Fiziki olarak aldığınız ürünlerin ERP serilerini okutun (
                                    <strong>{scannedAcceptMap[t.id]?.length ?? 0} / {t.items.length}</strong>).
                                  </div>
                                  <form
                                    onSubmit={(e) => {
                                      e.preventDefault();
                                      const code = (acceptScanCode[t.id] ?? '').trim();
                                      if (!code) return;
                                      const matched = t.items.find((it) => it.erpSerial.trim() === code);
                                      if (!matched) {
                                        setError(`"${code}" bu teslim fişinde yer almıyor!`);
                                        return;
                                      }
                                      setError('');
                                      const cur = scannedAcceptMap[t.id] ?? [];
                                      const next = cur.includes(matched.erpSerial) ? cur : [...cur, matched.erpSerial];
                                      setScannedAcceptMap((prev) => ({ ...prev, [t.id]: next }));
                                      setAcceptScanCode((prev) => ({ ...prev, [t.id]: '' }));
                                      if (next.length >= t.items.length) {
                                        void handleAcceptTransfer(t);
                                      }
                                    }}
                                    style={{ display: 'flex', gap: 6, alignItems: 'center' }}
                                  >
                                    <input
                                      placeholder="ERP seri okutun…"
                                      value={acceptScanCode[t.id] ?? ''}
                                      onChange={(e) => setAcceptScanCode((prev) => ({ ...prev, [t.id]: e.target.value }))}
                                      style={{ width: 200, fontFamily: 'monospace' }}
                                    />
                                    <button type="submit" className="sm primary">
                                      Okut
                                    </button>
                                  </form>
                                </div>
                              )}
                              <div style={{ fontWeight: 600, marginBottom: 8 }}>
                                Barkod / Grup Özeti {t.note ? `— Not: ${t.note}` : ''}
                              </div>
                              <table style={{ marginBottom: 14, background: '#fff' }}>
                                <thead>
                                  <tr>
                                    <th>Barkod</th>
                                    <th>Ürün</th>
                                    <th>Grubu</th>
                                    <th>Adet</th>
                                    <th>Teslim Adet</th>
                                    <th>KALAN</th>
                                    <th>Son Teslimat</th>
                                    <th>Teslim Eden → Alan</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {t.groupedRows.map((g) => (
                                    <tr key={`${g.productId}-${g.barcodeCode}`}>
                                      <td><span className="code-pill">{g.barcodeCode}</span></td>
                                      <td>{g.productName}</td>
                                      <td><span className="badge neutral">{g.categoryGroup}</span></td>
                                      <td>{g.totalQty}</td>
                                      <td>{g.releasedQty}</td>
                                      <td><strong>{g.remainingQty}</strong></td>
                                      <td className="muted" style={{ fontSize: 12 }}>{fmt(g.lastReleasedAt)}</td>
                                      <td style={{ fontSize: 12 }}>
                                        {g.lastReleasedBy || g.lastReceivedBy
                                          ? `${g.lastReleasedBy?.name ?? '—'} → ${g.lastReceivedBy?.name ?? '—'}`
                                          : '—'}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>

                              <div style={{ fontWeight: 600, marginBottom: 8 }}>ERP Seri Bazlı İzleme ({t.items.length} cihaz)</div>
                              <table style={{ background: '#fff' }}>
                                <thead>
                                  <tr>
                                    <th>ERP Seri</th>
                                    <th>Ürün</th>
                                    <th>Durum</th>
                                    <th>KK Teslim Alma Saati</th>
                                    <th>Derece / Yorum</th>
                                    <th>Çıkış Fişi</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {t.items.map((item) => (
                                    <tr key={item.id}>
                                      <td><span className="code-pill">{item.erpSerial}</span></td>
                                      <td>{item.productName}</td>
                                      <td><span className="badge neutral">{UNIT_STATUS_TR[item.unitStatus] ?? item.unitStatus}</span></td>
                                      <td className="muted" style={{ fontSize: 12 }}>
                                        {fmt(item.qcStartedAt)}
                                        {item.qcStartedBy ? ` (${item.qcStartedBy.name})` : ''}
                                      </td>
                                      <td>
                                        {item.qcGrade ? <strong>Derece {item.qcGrade}</strong> : '—'}
                                        {item.qcNotes ? <span className="muted"> · {item.qcNotes}</span> : null}
                                      </td>
                                      <td>
                                        {item.release ? (
                                          <span>
                                            <span className="code-pill">{item.release.releaseNo}</span>{' '}
                                            <span className="muted" style={{ fontSize: 12 }}>
                                              ({QC_RELEASE_STATUS_TR[item.release.status] ?? item.release.status})
                                            </span>
                                          </span>
                                        ) : (
                                          <span className="muted">KK'da</span>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                  {!transfersQ.isLoading && (transfersQ.data?.length ?? 0) === 0 && (
                    <tr>
                      <td colSpan={9} className="muted">Henüz KK teslim fişi oluşturulmamış.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* ═══════════════ TAB: ÜRÜN TALEPLERİ (KK ↔ DEPO) ═══════════════ */}
      {tab === 'requests' && (
        <>
          <div className="card flush" style={{ marginBottom: 16 }}>
            <div
              className="card-header"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 12,
              }}
            >
              <div>
                <h2>Kalite Kontrol Ürün Talepleri</h2>
                <p className="page-subtitle" style={{ margin: 0 }}>
                  Kalite Kontrol Yöneticisi depodan test &amp; muayene için ürün talep edebilir. Depo yöneticisi onaylayınca ürün KK teslimatına sevk edilir; depoda ürün yok ise KK yöneticisine bildirim düşer.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="primary"
                  onClick={() => {
                    setReqSelectedProduct(null);
                    setReqProductName('');
                    setReqBarcode('');
                    setReqQty(1);
                    setReqNote('');
                    setShowNewReqModal(true);
                  }}
                >
                  + Depodan Ürün Talep Et
                </button>
                <button onClick={() => requestsQ.refetch()}>🔄 Yenile</button>
              </div>
            </div>

            {/* Filtreler */}
            <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className="muted" style={{ fontSize: 13, fontWeight: 500 }}>Durum Filtresi:</span>
              <button
                type="button"
                className={`sm ${reqStatusFilter === 'ALL' ? 'primary' : ''}`}
                onClick={() => setReqStatusFilter('ALL')}
              >
                Tümü ({requestsQ.data?.length ?? 0})
              </button>
              <button
                type="button"
                className={`sm ${reqStatusFilter === 'PENDING' ? 'primary' : ''}`}
                onClick={() => setReqStatusFilter('PENDING')}
              >
                ⏳ Depo Onayı Bekleyen ({requestsQ.data?.filter((r) => r.status === 'PENDING').length ?? 0})
              </button>
              <button
                type="button"
                className={`sm ${reqStatusFilter === 'ACCEPTED' ? 'primary' : ''}`}
                onClick={() => setReqStatusFilter('ACCEPTED')}
              >
                ✓ Kabul Edilen ({requestsQ.data?.filter((r) => r.status === 'ACCEPTED').length ?? 0})
              </button>
              <button
                type="button"
                className={`sm ${reqStatusFilter === 'NOT_AVAILABLE' ? 'primary' : ''}`}
                style={{ borderColor: reqStatusFilter === 'NOT_AVAILABLE' ? '#ef4444' : undefined }}
                onClick={() => setReqStatusFilter('NOT_AVAILABLE')}
              >
                ✕ Depoda Ürün Yok ({requestsQ.data?.filter((r) => r.status === 'NOT_AVAILABLE').length ?? 0})
              </button>
            </div>

            {requestsQ.isLoading && <div style={{ padding: 16 }} className="muted">Talepler yükleniyor…</div>}

            {!requestsQ.isLoading && (requestsQ.data?.length ?? 0) === 0 && (
              <div style={{ padding: 24, textAlign: 'center' }} className="muted">
                Henüz herhangi bir kalite kontrol ürün talebi oluşturulmamış. Yukarıdaki "+ Depodan Ürün Talep Et" butonunu kullanarak depodan ürün isteyebilirsiniz.
              </div>
            )}

            {!requestsQ.isLoading && (requestsQ.data?.length ?? 0) > 0 && (
              <div style={{ overflowX: 'auto' }}>
                <table>
                  <thead>
                    <tr>
                      <th>Talep No</th>
                      <th>Talep Edilen Ürün</th>
                      <th>Barkod</th>
                      <th>Miktar</th>
                      <th>Depo Stok Durumu</th>
                      <th>Talep Eden</th>
                      <th>Depo Sorumlusu</th>
                      <th>Durum</th>
                      <th>Depo Yanıtı / Not</th>
                      <th>İşlemler</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(requestsQ.data ?? [])
                      .filter((r) => (reqStatusFilter === 'ALL' ? true : r.status === reqStatusFilter))
                      .map((req) => {
                        const isPending = req.status === 'PENDING';
                        const isAccepted = req.status === 'ACCEPTED';
                        const isNotAvail = req.status === 'NOT_AVAILABLE';
                        const isCancelled = req.status === 'CANCELLED';

                        return (
                          <tr
                            key={req.id}
                            style={{
                              backgroundColor: isNotAvail && !req.dismissedByRequester ? '#fff1f2' : undefined,
                            }}
                          >
                            <td style={{ fontWeight: 600 }}>{req.requestNo}</td>
                            <td>
                              <div style={{ fontWeight: 600 }}>{req.productName}</div>
                              {req.product?.model && (
                                <div className="muted" style={{ fontSize: 12 }}>Model: {req.product.model}</div>
                              )}
                              {req.note && (
                                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                                  📝 <em>KK Notu: {req.note}</em>
                                </div>
                              )}
                            </td>
                            <td>
                              <code>{req.barcodeCode || '—'}</code>
                            </td>
                            <td style={{ textAlign: 'center', fontWeight: 600 }}>{req.requestedQty} adet</td>
                            <td>
                              {req.availableCount > 0 ? (
                                <span
                                  className="badge ACTIVE"
                                  title="Depoda serbest/uygun durumdaki birim sayısı"
                                >
                                  ✓ {req.availableCount} adet mevcut
                                </span>
                              ) : (
                                <span className="badge neutral" title="Depoda uygun serbest birim bulunmuyor">
                                  0 adet
                                </span>
                              )}
                            </td>
                            <td>
                              <div style={{ fontWeight: 500 }}>{req.requestedByName}</div>
                              <div className="muted" style={{ fontSize: 11 }}>{fmt(req.createdAt)}</div>
                            </td>
                            <td>
                              <div>{req.respondedByName || req.assignedWarehouseUserName || 'Depo Birimi'}</div>
                              {req.respondedAt && (
                                <div className="muted" style={{ fontSize: 11 }}>{fmt(req.respondedAt)}</div>
                              )}
                            </td>
                            <td>
                              {isPending && <span className="badge DRAFT">⏳ Depo Onayı Bekliyor</span>}
                              {isAccepted && <span className="badge ACTIVE">✓ Kabul Edildi</span>}
                              {isNotAvail && <span className="badge FAIL">✕ Depoda Ürün Yok</span>}
                              {isCancelled && <span className="badge neutral">İptal Edildi</span>}
                            </td>
                            <td style={{ maxWidth: 220 }}>
                              {req.responseNote ? (
                                <div style={{ fontSize: 12, color: isNotAvail ? '#b91c1c' : 'inherit' }}>
                                  {req.responseNote}
                                </div>
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                {isPending && canHandover && (
                                  <button
                                    type="button"
                                    className="sm primary"
                                    onClick={() => openRespondModal(req)}
                                    title="Depodaki cihazları seçerek KK'ya sevk et veya ürün yok olarak bildir"
                                  >
                                    Yanıtla / Karşıla
                                  </button>
                                )}
                                {isPending && canManageQc && (
                                  <button
                                    type="button"
                                    className="sm"
                                    onClick={() => handleCancelReq(req.id)}
                                    disabled={busy}
                                  >
                                    İptal
                                  </button>
                                )}
                                {isAccepted && req.qcTransfer && (
                                  <button
                                    type="button"
                                    className="sm"
                                    onClick={() => {
                                      setTab('handover');
                                      setExpandedTransferId(req.qcTransferId);
                                    }}
                                  >
                                    Fiş: {req.qcTransfer.transferNo} →
                                  </button>
                                )}
                                {isNotAvail && !req.dismissedByRequester && (
                                  <button
                                    type="button"
                                    className="sm"
                                    onClick={() => handleDismissReqAlert(req.id)}
                                    disabled={busy}
                                  >
                                    ✓ Bildirimi Kapat
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* ── MODAL: YENİ ÜRÜN TALEBİ OLUŞTURMA ── */}
          {showNewReqModal && (
            <div
              style={{
                position: 'fixed',
                inset: 0,
                backgroundColor: 'rgba(0,0,0,0.5)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 1000,
                padding: 16,
              }}
            >
              <div
                className="card"
                style={{
                  width: '100%',
                  maxWidth: 580,
                  maxHeight: '90vh',
                  overflowY: 'auto',
                  background: '#fff',
                  borderRadius: 12,
                  boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)',
                  padding: 24,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <h3 style={{ margin: 0, fontSize: 18 }}>Depodan Kalite Kontrol İçin Ürün Talep Et</h3>
                  <button
                    type="button"
                    className="sm"
                    onClick={() => setShowNewReqModal(false)}
                    style={{ border: 'none', background: 'transparent', fontSize: 18, cursor: 'pointer' }}
                  >
                    ✕
                  </button>
                </div>

                <form onSubmit={handleCreateRequest} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                      Katalogdan Ürün Ara (Opsiyonel):
                    </label>
                    <input
                      type="text"
                      placeholder="Ürün adı, model veya barkod yazarak arayın…"
                      value={reqSearch}
                      onChange={(e) => searchProductsForReq(e.target.value)}
                    />
                    {reqSearching && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>Aranıyor…</div>}
                    {reqSearchResults.length > 0 && (
                      <div
                        style={{
                          maxHeight: 160,
                          overflowY: 'auto',
                          border: '1px solid var(--border)',
                          borderRadius: 6,
                          marginTop: 4,
                          background: '#fff',
                        }}
                      >
                        {reqSearchResults.map((p) => {
                          const primaryBarcode = p.variants?.[0]?.barcodes?.[0]?.code || '';
                          return (
                            <div
                              key={p.id}
                              onClick={() => {
                                setReqSelectedProduct(p);
                                setReqProductName(p.name);
                                setReqBarcode(primaryBarcode);
                                setReqSearchResults([]);
                                setReqSearch(p.name);
                              }}
                              style={{
                                padding: '8px 12px',
                                borderBottom: '1px solid #f1f5f9',
                                cursor: 'pointer',
                                fontSize: 13,
                              }}
                              onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#f8fafc')}
                              onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                            >
                              <div style={{ fontWeight: 600 }}>{p.name}</div>
                              <div className="muted" style={{ fontSize: 11 }}>
                                {p.model ? `Model: ${p.model} · ` : ''}
                                Barkod: {primaryBarcode || 'Barkodsuz'}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                      Talep Edilen Ürün Adı <span style={{ color: 'red' }}>*</span>:
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="Örn: Samsung Galaxy S24 128GB Siyah"
                      value={reqProductName}
                      onChange={(e) => setReqProductName(e.target.value)}
                    />
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                        Barkod (Opsiyonel):
                      </label>
                      <input
                        type="text"
                        placeholder="Örn: 8806094000764"
                        value={reqBarcode}
                        onChange={(e) => setReqBarcode(e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                        İstenen Adet <span style={{ color: 'red' }}>*</span>:
                      </label>
                      <input
                        type="number"
                        min="1"
                        required
                        value={reqQty}
                        onChange={(e) => setReqQty(Math.max(1, parseInt(e.target.value) || 1))}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                      Yönlendirilecek Depo Sorumlusu:
                    </label>
                    <select
                      value={reqWarehouseUserId}
                      onChange={(e) => setReqWarehouseUserId(e.target.value)}
                    >
                      <option value="">Tüm Depo Yöneticileri (Genel Havuz)</option>
                      {whManagersQ.data?.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.fullName}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                      Talep Gerekçesi / Muayene Notu (Opsiyonel):
                    </label>
                    <textarea
                      rows={3}
                      placeholder="Örn: Müşteri iadesi numunesi incelenecek / Kasa ve ekran kozmetik durumu test edilecek"
                      value={reqNote}
                      onChange={(e) => setReqNote(e.target.value)}
                    />
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
                    <button type="button" onClick={() => setShowNewReqModal(false)} disabled={busy}>
                      Vazgeç
                    </button>
                    <button type="submit" className="primary" disabled={busy || !reqProductName.trim()}>
                      {busy ? 'Gönderiliyor…' : '✓ Talebi Gönder'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* ── MODAL: DEPO YÖNETİCİSİ TALEBİ YANITLAMA ── */}
          {respondingReq && (
            <div
              style={{
                position: 'fixed',
                inset: 0,
                backgroundColor: 'rgba(0,0,0,0.5)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 1000,
                padding: 16,
              }}
            >
              <div
                className="card"
                style={{
                  width: '100%',
                  maxWidth: 680,
                  maxHeight: '90vh',
                  overflowY: 'auto',
                  background: '#fff',
                  borderRadius: 12,
                  boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)',
                  padding: 24,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 18 }}>Kalite Kontrol Ürün Talebini Karşıla</h3>
                    <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                      Talep No: <strong>{respondingReq.requestNo}</strong> · Talep Eden: {respondingReq.requestedByName}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="sm"
                    onClick={() => setRespondingReq(null)}
                    style={{ border: 'none', background: 'transparent', fontSize: 18, cursor: 'pointer' }}
                  >
                    ✕
                  </button>
                </div>

                <div
                  style={{
                    backgroundColor: '#f8fafc',
                    padding: '12px 16px',
                    borderRadius: 8,
                    marginBottom: 16,
                    border: '1px solid #e2e8f0',
                  }}
                >
                  <div style={{ fontSize: 15, fontWeight: 600 }}>{respondingReq.productName}</div>
                  <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                    İstenen Miktar: <strong>{respondingReq.requestedQty} adet</strong>
                    {respondingReq.barcodeCode ? ` · Barkod: ${respondingReq.barcodeCode}` : ''}
                  </div>
                  {respondingReq.note && (
                    <div style={{ fontSize: 13, marginTop: 6, color: '#334155' }}>
                      💬 <em>KK Açıklaması: {respondingReq.note}</em>
                    </div>
                  )}
                </div>

                {/* Depo Stok Kontrolü & Birim Listesi */}
                <div style={{ marginBottom: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>
                      Depodaki Uygun Cihazlar ({candUnitsForReq.length} adet):
                    </div>
                    {candUnitsForReq.length > 0 && (
                      <span className="muted" style={{ fontSize: 12 }}>
                        Seçilen: {selectedUnitIdsForReq.length} / {respondingReq.requestedQty} adet
                      </span>
                    )}
                  </div>

                  {reqLoadingCand && <div className="muted" style={{ fontSize: 13 }}>Depo stoğu taranıyor…</div>}

                  {!reqLoadingCand && candUnitsForReq.length === 0 && (
                    <div
                      style={{
                        padding: '14px 16px',
                        backgroundColor: '#fff1f2',
                        color: '#991b1b',
                        borderRadius: 8,
                        fontSize: 13,
                        border: '1px solid #fecdd3',
                      }}
                    >
                      ⚠️ <strong>Depoda bu ürüne ait serbest uygun birim bulunamadı.</strong>
                      <div style={{ marginTop: 4 }}>
                        Lütfen aşağıdan <strong>"Depoda Ürün Yok"</strong> seçeneğini kullanarak KK yöneticisine bildirim gönderin.
                      </div>
                    </div>
                  )}

                  {!reqLoadingCand && candUnitsForReq.length > 0 && (
                    <div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
                      <table>
                        <thead>
                          <tr>
                            <th style={{ width: 40, textAlign: 'center' }}>Seç</th>
                            <th>ERP Seri No</th>
                            <th>Varyant</th>
                            <th>Barkod</th>
                            <th>Lokasyon / Raf</th>
                            <th>Durum</th>
                          </tr>
                        </thead>
                        <tbody>
                          {candUnitsForReq.map((u) => {
                            const isSelected = selectedUnitIdsForReq.includes(u.id);
                            return (
                              <tr
                                key={u.id}
                                style={{ backgroundColor: isSelected ? '#eff6ff' : undefined, cursor: 'pointer' }}
                                onClick={() => {
                                  if (isSelected) {
                                    setSelectedUnitIdsForReq(selectedUnitIdsForReq.filter((id) => id !== u.id));
                                  } else {
                                    setSelectedUnitIdsForReq([...selectedUnitIdsForReq, u.id]);
                                  }
                                }}
                              >
                                <td style={{ textAlign: 'center' }}>
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={() => { }}
                                  />
                                </td>
                                <td style={{ fontWeight: 600 }}>
                                  <code>{u.erpSerial}</code>
                                </td>
                                <td>{u.variantName}</td>
                                <td>{u.barcodeCode}</td>
                                <td>{u.location}</td>
                                <td>
                                  <span className="badge neutral">{UNIT_STATUS_TR[u.status] ?? u.status}</span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div style={{ marginBottom: 16 }}>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                    Depo Yanıt Açıklaması (Opsiyonel):
                  </label>
                  <textarea
                    rows={2}
                    placeholder="Örn: 1 adet cihaz raftan alınıp KK için hazırlandı / Depo stoğunda bulunamadı..."
                    value={reqResponseNote}
                    onChange={(e) => setReqResponseNote(e.target.value)}
                  />
                </div>

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12,
                    borderTop: '1px solid var(--border)',
                    paddingTop: 16,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => handleRespondRequest('NOT_AVAILABLE')}
                    disabled={busy}
                    style={{
                      color: '#b91c1c',
                      borderColor: '#fca5a5',
                      backgroundColor: '#fef2f2',
                    }}
                    title="Depoda ürün olmadığını bildirir ve KK yöneticisine bildirim düşürür"
                  >
                    ✕ Ürün Depoda Yok (Bildir)
                  </button>

                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" onClick={() => setRespondingReq(null)} disabled={busy}>
                      Kapat
                    </button>
                    <button
                      type="button"
                      className="primary"
                      onClick={() => handleRespondRequest('ACCEPT')}
                      disabled={busy || (candUnitsForReq.length > 0 && selectedUnitIdsForReq.length === 0)}
                      title="Seçilen cihazlarla KK teslim fişi oluşturur"
                    >
                      {busy ? 'İşleniyor…' : '✓ Kabul Et & KK\'ya Gönder'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* ═══════════════ TAB 2: KK MUAYENE İSTASYONU (ELEMAN) ═══════════════ */}
      {tab === 'inspect' && (
        <>
          {canWriteQc && (
            <form
              className="card"
              onSubmit={(e) => {
                e.preventDefault();
                startInspection(scanSerial);
              }}
            >
              <h2 style={{ marginTop: 0 }}>ERP Seri Numarası Okut (Teslim Al &amp; Muayene Başlat)</h2>
              <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
                KK elemanı cihazın ERP serisini okuttuğunda teslim alma saati sunucu saatiyle kaydedilir.
              </p>
              <div className="toolbar" style={{ marginBottom: 0 }}>
                <input
                  autoFocus
                  placeholder="10 haneli ERP Seri No okutun (ör. 1000000001)…"
                  value={scanSerial}
                  onChange={(e) => setScanSerial(e.target.value)}
                  style={{ flex: 1, fontSize: 15, padding: '10px 12px' }}
                />
                <button className="primary" disabled={busy || !scanSerial.trim()}>
                  Teslim Al &amp; Başlat
                </button>
              </div>
            </form>
          )}

          {activeUnit && (
            <form className="card flush" onSubmit={handleComplete} style={{ borderLeft: '4px solid var(--accent)' }}>
              <div className="card-header">
                <h2>
                  Aktif QC Muayenesi — <span className="code-pill">{activeUnit.erpSerial}</span>
                </h2>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {canWriteQc && (
                    <button
                      type="button"
                      className="sm"
                      style={{ borderColor: '#f59e0b', background: '#fffbeb', color: '#92400e', fontWeight: 600 }}
                      onClick={openReassignModal}
                      title="Kutu içinden farklı renk/model ürün çıktıysa ERP serisine bağlı EAN / SKU / ürünü zorunlu yorumla değiştirin"
                    >
                      🔄 Ürün / EAN / SKU Değiştir
                    </button>
                  )}
                  <button type="button" className="sm" onClick={() => setActiveUnit(null)}>
                    Kapat
                  </button>
                </div>
              </div>
              <div style={{ padding: '18px 20px' }}>
                <div className="meta-grid" style={{ marginBottom: 16 }}>
                  <div className="meta-item">
                    <label>Ürün Adı</label>
                    <div className="meta-value">{activeUnit.variant.product.name}</div>
                    {activeUnit.categoryPath && activeUnit.categoryPath.length > 0 && (
                      <CategoryPath categoryPath={activeUnit.categoryPath} style={{ marginTop: 4 }} />
                    )}
                  </div>
                  <div className="meta-item">
                    <label>SKU / Barkod</label>
                    <div className="meta-value">
                      <span className="code-pill">{activeUnit.variant.sku}</span>{' '}
                      <span className="code-pill">
                        {activeUnit.barcodeCode ?? activeUnit.variant.barcodes[0]?.code ?? activeUnit.variant.sku}
                      </span>
                    </div>
                  </div>
                  <div className="meta-item">
                    <label>Muayeneyi Yapan KK Personeli</label>
                    <div className="meta-value">
                      <strong>{activeUnit.inspectorName || me?.fullName || 'Kalite Kontrol Personeli'}</strong>
                    </div>
                  </div>
                  <div className="meta-item">
                    <label>Teslim Alma Saati (KK Elemanı)</label>
                    <div className="meta-value">{fmt(activeUnit.qcStartedAt)}</div>
                  </div>
                  {activeUnit.latestTransfer && (
                    <div className="meta-item" style={{ gridColumn: '1 / -1' }}>
                      <label>Depodan Teslim Eden → KK Teslim Alan</label>
                      <div className="meta-value" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <span>👤 Depo: <strong>{activeUnit.latestTransfer.handedOverByName ?? 'Depo Sorumlusu'}</strong></span>
                        <span>➔</span>
                        <span>👤 KK: <strong>{activeUnit.latestTransfer.acceptedByName ?? 'KK Sorumlusu'}</strong></span>
                        <span className="muted">({activeUnit.latestTransfer.transferNo})</span>
                        <button
                          type="button"
                          className="sm secondary"
                          style={{ marginLeft: 'auto' }}
                          onClick={() => setSelectedCardSerial(activeUnit.erpSerial)}
                        >
                          📋 Detaylı Muayene Kartı &amp; Teslim Zinciri
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* 3 Adımlı Açılır/Kapanır Kalite Kontrol Akışı */}
                {(() => {
                  const prodId = (activeUnit as any)?.productId ?? (activeUnit as any)?.variant?.product?.id ?? null;
                  const statusVals = Object.values(schemaPartStatuses);
                  const scratchCount = statusVals.filter((v) => v === 'SCRATCH').length;
                  const damagedCount = statusVals.filter((v) => v === 'DAMAGED' || v === 'CRACKED').length;
                  const missingCount = statusVals.filter((v) => v === 'MISSING').length;
                  const markedCount = statusVals.length;
                  const cellsRemaining = Math.max(0, schemaProgress.total - schemaProgress.completed);

                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
                      <div
                        style={{
                          padding: '9px 12px',
                          borderRadius: 8,
                          border: isE4Scrap ? '1.5px solid var(--danger)' : '1px solid var(--border-strong)',
                          background: isE4Scrap ? '#fef2f2' : 'var(--surface-subtle)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 10,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span style={{ fontSize: 13, fontWeight: 600 }}>
                          {isE4Scrap
                            ? '⚠️ Ürün E4 Hurda / Paramparça olarak sabitlendi — 2. adımda sağlam/kurtarılabilir parçaları sarf malzemeye ayırabilirsiniz.'
                            : '⚠️ Ürün bariz hurda / paramparça mı?'}
                        </span>
                        <button
                          type="button"
                          aria-pressed={isE4Scrap}
                          className={isE4Scrap ? 'sm danger' : 'sm'}
                          style={!isE4Scrap ? { borderColor: '#f59e0b', background: '#fffbeb', color: '#92400e', fontWeight: 600 } : undefined}
                          onClick={() => handleToggleE4Scrap(!isE4Scrap)}
                        >
                          {isE4Scrap ? '✓ E4 Sabitlendi (İptal)' : '⚠ E4 Hurda / Paramparça İşaretle'}
                        </button>
                      </div>

                      {/* 1. ADIM: Kutu İncelemesi */}
                      <div style={{ borderRadius: 8, border: '1.5px solid #cbd5e1', background: '#fff', overflow: 'hidden' }}>
                        <button
                          type="button"
                          onClick={() => setQcStep(1)}
                          style={{
                            width: '100%',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '10px 14px',
                            background: qcStep === 1 ? '#eff6ff' : '#f8fafc',
                            border: 'none',
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <strong style={{ fontSize: 13.5, color: '#0f172a' }}>1. 📦 Kutu İncelemesi</strong>
                          <span
                            className={`badge ${
                              boxStatus === 'MISSING'
                                ? 'FAIL'
                                : boxStatus === 'DAMAGED'
                                  ? 'WARNING'
                                  : boxStatus === 'INTACT'
                                    ? 'ACTIVE'
                                    : 'DRAFT'
                            }`}
                            style={{ fontSize: 11 }}
                          >
                            {boxStatus === 'INTACT'
                              ? '✓ Kutu Sıfır'
                              : boxStatus === 'MISSING'
                                ? '✕ Kutu Yok (D)'
                                : boxStatus === 'DAMAGED'
                                  ? `⚠️ Kutu Hasarlı (${
                                      boxDamageLevel === 'MINIMAL'
                                        ? 'Çok Az - A'
                                        : boxDamageLevel === 'HEAVY'
                                          ? 'Ağır - C'
                                          : boxDamageLevel === 'MODERATE'
                                            ? 'Orta - B'
                                            : 'Seviye Seçin'
                                    })`
                                  : 'Bekliyor'}
                          </span>
                        </button>
                        {qcStep === 1 && (
                          <div style={{ padding: '12px 14px', borderTop: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 13 }}>Kutu durumu nedir? *</span>
                              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className={boxStatus === 'INTACT' ? 'sm primary' : 'sm'}
                                  onClick={() => {
                                    setBoxStatus('INTACT');
                                    setBoxDamageLevel(null);
                                    latestBoxDamageRef.current = null;
                                    recomputeGradeFromSteps(qcTree, 'INTACT', latestStatusesRef.current, latestScratchRef.current, missingFromStock, null);
                                    setQcStep(2);
                                  }}
                                >
                                  ✓ Kutu Sıfır
                                </button>
                                <button
                                  type="button"
                                  className={boxStatus === 'DAMAGED' ? 'sm danger' : 'sm'}
                                  onClick={() => {
                                    setBoxStatus('DAMAGED');
                                    setBoxDamageLevel(null);
                                    latestBoxDamageRef.current = null;
                                    recomputeGradeFromSteps(qcTree, 'DAMAGED', latestStatusesRef.current, latestScratchRef.current, missingFromStock, null);
                                  }}
                                >
                                  ⚠️ Kutu Hasarlı
                                </button>
                                <button
                                  type="button"
                                  className={boxStatus === 'MISSING' ? 'sm danger' : 'sm'}
                                  onClick={() => {
                                    setBoxStatus('MISSING');
                                    setBoxDamageLevel(null);
                                    latestBoxDamageRef.current = null;
                                    recomputeGradeFromSteps(qcTree, 'MISSING', latestStatusesRef.current, latestScratchRef.current, missingFromStock, null);
                                    setQcStep(2);
                                  }}
                                >
                                  ✕ Kutu Yok (D)
                                </button>
                              </div>
                            </div>

                            {boxStatus === 'DAMAGED' && (
                              <div style={{ padding: '10px 12px', borderRadius: 6, background: '#fffbeb', border: '1px solid #fde68a', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                <span style={{ fontSize: 12.5, fontWeight: 600 }}>Kutu hasarı ne seviyede? *</span>
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    className={boxDamageLevel === 'MINIMAL' ? 'sm primary' : 'sm'}
                                    onClick={() => {
                                      setBoxDamageLevel('MINIMAL');
                                      latestBoxDamageRef.current = 'MINIMAL';
                                      recomputeGradeFromSteps(qcTree, 'DAMAGED', latestStatusesRef.current, latestScratchRef.current, missingFromStock, 'MINIMAL');
                                      setQcStep(2);
                                    }}
                                  >
                                    Çok Az / Önemsiz (A)
                                  </button>
                                  <button
                                    type="button"
                                    className={boxDamageLevel === 'MODERATE' ? 'sm warn' : 'sm'}
                                    onClick={() => {
                                      setBoxDamageLevel('MODERATE');
                                      latestBoxDamageRef.current = 'MODERATE';
                                      recomputeGradeFromSteps(qcTree, 'DAMAGED', latestStatusesRef.current, latestScratchRef.current, missingFromStock, 'MODERATE');
                                      setQcStep(2);
                                    }}
                                  >
                                    Orta Hasarlı (B)
                                  </button>
                                  <button
                                    type="button"
                                    className={boxDamageLevel === 'HEAVY' ? 'sm danger' : 'sm'}
                                    onClick={() => {
                                      setBoxDamageLevel('HEAVY');
                                      latestBoxDamageRef.current = 'HEAVY';
                                      recomputeGradeFromSteps(qcTree, 'DAMAGED', latestStatusesRef.current, latestScratchRef.current, missingFromStock, 'HEAVY');
                                      setQcStep(2);
                                    }}
                                  >
                                    Ağır Hasarlı / Yırtık (C)
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {/* 2. ADIM: Ürün İçeriği & Parça İncelemesi (Şema) */}
                      <div style={{ borderRadius: 8, border: '1.5px solid #cbd5e1', background: '#fff', overflow: 'hidden' }}>
                        <button
                          type="button"
                          onClick={() => setQcStep(2)}
                          style={{
                            width: '100%',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '10px 14px',
                            background: qcStep === 2 ? '#eff6ff' : '#f8fafc',
                            border: 'none',
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <strong style={{ fontSize: 13.5, color: '#0f172a' }}>2. 🧩 Ürün İçeriği &amp; Parça İncelemesi</strong>
                          <span className={`badge ${markedCount > 0 ? 'WARNING' : 'ACTIVE'}`} style={{ fontSize: 11 }}>
                            {markedCount === 0 ? '✓ Tüm Parçalar Tam / Sıfır' : `⚠️ ${markedCount} Parça İşaretli`}
                          </span>
                        </button>
                        <div style={{ display: qcStep === 2 ? 'flex' : 'none', padding: '12px 14px', borderTop: '1px solid #e2e8f0', flexDirection: 'column', gap: 10 }}>
                            <div className="muted" style={{ fontSize: 12 }}>
                              Her hücreyi fiziksel ürünle karşılaştırarak <strong>Sıfır / Çizik / Çatlak / Kırık / Eksik (1-5)</strong> seçin; kusur veya eksikte açılan zorunlu alt soruyu <strong>(A/B)</strong> yanıtlayın.
                            </div>
                            {prodId && (
                              <InteractivePartSchema
                                key={`${activeUnit.id}-${prodId}`}
                                productId={prodId}
                                unitId={activeUnit.id}
                                unitGrade={isE4Scrap ? 'E4' : (activeUnit.qcGrade ?? grade)}
                                canManage={false}
                                onNotice={(m) => setSuccess(m)}
                                onError={(e) => setError(e)}
                                onPartStatusesChange={(nextStatuses) => {
                                  setSchemaPartStatuses(nextStatuses);
                                  recomputeGradeFromSteps(latestTreeRef.current, latestBoxRef.current, nextStatuses, latestScratchRef.current);
                                }}
                                onMissingPartIdsChange={setMissingSchemaPartIds}
                                onDerivedFindingsChange={handleDerivedFindingsChange}
                                onProgressChange={setSchemaProgress}
                              />
                            )}

                            {schemaProgress.total > 0 ? (
                              (scratchCount > 0 || damagedCount > 0 || missingCount > 0) && (
                                <div className="info-banner" style={{ marginBottom: 0 }}>
                                  <span>
                                    <strong>Hücre Alt Soru Özeti:</strong>{' '}
                                    {[
                                      scratchCount > 0
                                        ? `${scratchCount} Çizik (${scratchLevel === 'DEEP' ? 'Derin D' : 'Kılcal C'})`
                                        : null,
                                      damagedCount > 0
                                        ? `${damagedCount} Kırık/Çatlak (${qcTree.damageBlocksFunction ? 'İşlevi Engelliyor E2' : 'Kozmetik D2'})`
                                        : null,
                                      missingCount > 0
                                        ? `${missingCount} Eksik (${qcTree.missingBlocksFunction ? 'Kullanıma Engel E3' : 'Engel Değil D3'})`
                                        : null,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </span>
                                </div>
                              )
                            ) : (
                              <>
                                {/* İşaretlenen duruma göre dinamik alt sorular */}
                                {scratchCount > 0 && (
                                  <div style={{ padding: '8px 10px', borderRadius: 6, background: '#fffbeb', border: '1px solid #fcd34d', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>↳ Çizik işaretlenen parça(lar) için çizik seviyesi nedir?</span>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                      <button
                                        type="button"
                                        className={scratchLevel === 'LIGHT' ? 'sm primary' : 'sm'}
                                        onClick={() => {
                                          setScratchLevel('LIGHT');
                                          recomputeGradeFromSteps(latestTreeRef.current, latestBoxRef.current, latestStatusesRef.current, 'LIGHT');
                                        }}
                                      >
                                        Kılcal / Hafif (C)
                                      </button>
                                      <button
                                        type="button"
                                        className={scratchLevel === 'DEEP' ? 'sm danger' : 'sm'}
                                        onClick={() => {
                                          setScratchLevel('DEEP');
                                          recomputeGradeFromSteps(latestTreeRef.current, latestBoxRef.current, latestStatusesRef.current, 'DEEP');
                                        }}
                                      >
                                        Derin / Belirgin (D)
                                      </button>
                                    </div>
                                  </div>
                                )}

                                {damagedCount > 0 && (
                                  <div style={{ padding: '8px 10px', borderRadius: 6, background: '#fef2f2', border: '1px solid #fca5a5', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>↳ Kırık parçanın durumu ürünün çalışmasını / ana işlevini engelliyor mu?</span>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                      <button
                                        type="button"
                                        className={!qcTree.damageBlocksFunction ? 'sm primary' : 'sm'}
                                        onClick={() => applyTreeAndSuggestGrade({ ...latestTreeRef.current, damageBlocksFunction: false })}
                                      >
                                        Hayır, Kozmetik (D2)
                                      </button>
                                      <button
                                        type="button"
                                        className={qcTree.damageBlocksFunction ? 'sm danger' : 'sm'}
                                        onClick={() => applyTreeAndSuggestGrade({ ...latestTreeRef.current, damageBlocksFunction: true })}
                                      >
                                        Evet, Engelliyor (E2)
                                      </button>
                                    </div>
                                  </div>
                                )}

                                {missingCount > 0 && (
                                  <div style={{ padding: '8px 10px', borderRadius: 6, background: '#f8fafc', border: '1px solid #94a3b8', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>↳ Eksik (Yok) parça ürünün kullanımını / çalışmasını engelliyor mu?</span>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                      <button
                                        type="button"
                                        className={!qcTree.missingBlocksFunction ? 'sm primary' : 'sm'}
                                        onClick={() => applyTreeAndSuggestGrade({ ...latestTreeRef.current, missingBlocksFunction: false })}
                                      >
                                        Hayır, Engel Değil (D3)
                                      </button>
                                      <button
                                        type="button"
                                        className={qcTree.missingBlocksFunction ? 'sm danger' : 'sm'}
                                        onClick={() => applyTreeAndSuggestGrade({ ...latestTreeRef.current, missingBlocksFunction: true })}
                                      >
                                        Evet, Kullanıma Engel (E3)
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </>
                            )}

                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                              {!schemaProgress.allDone ? (
                                <span className="muted" style={{ fontSize: 12.5 }}>
                                  Fonksiyon testine geçmek için kalan <strong>{cellsRemaining}</strong> hücreyi incelemelisiniz.
                                </span>
                              ) : (
                                <span />
                              )}
                              <button type="button" className="sm primary" disabled={!schemaProgress.allDone} onClick={() => setQcStep(3)}>
                                Bitti
                              </button>
                            </div>
                          </div>
                      </div>

                      {/* 3. ADIM: Fonksiyon Testi & Otomatik Derece */}
                      <div style={{ borderRadius: 8, border: '1.5px solid #cbd5e1', background: '#fff', overflow: 'hidden' }}>
                        <button
                          type="button"
                          onClick={() => setQcStep(3)}
                          style={{
                            width: '100%',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '10px 14px',
                            background: qcStep === 3 ? '#eff6ff' : '#f8fafc',
                            border: 'none',
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <strong style={{ fontSize: 13.5, color: '#0f172a' }}>3. ⚡ Fonksiyon Testi &amp; Kalite Derecesi</strong>
                          <span className="badge ACTIVE" style={{ fontSize: 11 }}>
                            {gradeLock.mode === 'EXACT' ? `🔒 Kilitli Derece: ${grade}` : `Önerilen Derece: ${grade}`}
                          </span>
                        </button>
                        {qcStep === 3 && (
                          <div style={{ padding: '12px 14px', borderTop: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <strong style={{ fontSize: 13 }}>Ürün elektrik alıyor ve açılıyor mu?</strong>
                              <div style={{ display: 'flex', gap: 6 }}>
                                <button type="button" className={qcTree.powersOn ? 'sm primary' : 'sm'} onClick={() => applyTreeAndSuggestGrade({ ...qcTree, powersOn: true })}>Evet</button>
                                <button type="button" className={!qcTree.powersOn ? 'sm danger' : 'sm'} onClick={() => applyTreeAndSuggestGrade({ ...qcTree, powersOn: false })}>Hayır (E1)</button>
                              </div>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <strong style={{ fontSize: 13 }}>Ürün ana işlevini yerine getiriyor mu?</strong>
                              <div style={{ display: 'flex', gap: 6 }}>
                                <button type="button" className={qcTree.functionsProperly ? 'sm primary' : 'sm'} onClick={() => applyTreeAndSuggestGrade({ ...qcTree, functionsProperly: true })}>Evet</button>
                                <button type="button" className={!qcTree.functionsProperly ? 'sm danger' : 'sm'} onClick={() => applyTreeAndSuggestGrade({ ...qcTree, functionsProperly: false })}>Hayır (E)</button>
                              </div>
                            </div>
                            <div style={{ padding: '8px 12px', borderRadius: 6, background: '#f0fdf4', border: '1px solid #86efac', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <span style={{ fontSize: 12.5, fontWeight: 600 }}>Hesaplanan Kalite Derecesi:</span>
                              <span className="badge ACTIVE" style={{ fontSize: 13, padding: '3px 10px' }}>{grade}</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                              <button type="button" className="sm" onClick={() => setQcStep(2)}>
                                ← 2. Adıma Dön (Parça Etiketini Değiştir)
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {gradeLock.mode !== 'NONE' && (
                  <div className={gradeLock.mode === 'EXACT' ? 'error' : 'info-banner'} role="status" style={{ marginBottom: 10, fontSize: 13 }}>
                    {gradeLock.mode === 'EXACT' ? '🔒 ' : ''}
                    {gradeLockMessage(gradeLock)}
                  </div>
                )}
                <div className="row">
                  <QcGradeFields value={grade} onChange={handleGradeChange} idPrefix="qc-inspect" lock={gradeLock} />
                  <div className="field" style={{ flex: 2 }}>
                    <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>Açıklama * (Zorunlu, en fazla {QC_NOTE_MAX_CHARS} karakter)</span>
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 700,
                          color: notes.trim().length > QC_NOTE_MAX_CHARS ? '#dc2626' : '#475569',
                        }}
                      >
                        {notes.trim().length} / {QC_NOTE_MAX_CHARS} karakter
                      </span>
                    </label>
                    <input
                      required
                      maxLength={QC_NOTE_MAX_CHARS}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Kozmetik, kutu, aksesuar veya arıza/servis gözlemi…"
                    />
                  </div>
                </div>

                {activeUnit.qcGrade && (
                  <div className="field" style={{ marginTop: 2 }}>
                    {grade !== activeUnit.qcGrade ? (
                      <>
                        <label style={{ color: '#c2410c', fontWeight: 700 }}>
                          Derece Değişikliği Gerekçesi * (Derece {activeUnit.qcGrade} → {grade})
                        </label>
                        <input
                          required
                          maxLength={500}
                          value={gradeChangeReason}
                          onChange={(e) => setGradeChangeReason(e.target.value)}
                          placeholder="Önceki dereceden neden farklı? (ör. servis onarımı sonrası kutu ve kozmetik kontrolü)"
                          style={{ borderColor: '#f97316', background: '#fff7ed' }}
                        />
                      </>
                    ) : (
                      <div className="muted" style={{ fontSize: 12 }}>
                        Bu ürün daha önce Derece {activeUnit.qcGrade} olarak derecelendirilmiş (yeniden muayene).
                      </div>
                    )}
                  </div>
                )}

                {(() => {
                  const warrantyReq = checkUnitWarrantyRequired(activeUnit);
                  return (
                    <div className="row" style={{ marginTop: 4 }}>
                      <div className="field" style={{ maxWidth: 420 }}>
                        <label style={{ color: warrantyReq ? '#b45309' : undefined, fontWeight: warrantyReq ? 700 : undefined }}>
                          Garanti Numarası {warrantyReq ? '* (Bu ERP seri no için zorunlu)' : '(Opsiyonel · Bu ERP seri noya özel)'}
                        </label>
                        <input
                          className="mono"
                          required={warrantyReq}
                          value={warrantyNumber}
                          onChange={(e) => setWarrantyNumber(e.target.value)}
                          placeholder={
                            warrantyReq
                              ? 'Zorunlu: Garanti belgesi / seri numarasını girin veya okutun…'
                              : 'Varsa garanti numarasını girin…'
                          }
                          style={warrantyReq ? { borderColor: '#f59e0b', background: '#fffbeb' } : undefined}
                        />
                        {warrantyReq && (
                          <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                            Robot süpürge, mutfak ürünleri, kahve/espresso makineleri ve PC ürünlerinde zorunludur; muayene kartında ve serviste görünür.
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button className="primary" disabled={busy}>
                    {busy ? 'Kaydediliyor…' : `QC Tamamla & Derece ${grade} Etiketi Bas`}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPrintLabels([
                        {
                          unitId: activeUnit.id,
                          erpSerial: activeUnit.erpSerial,
                          barcodeCode:
                            activeUnit.barcodeCode ?? activeUnit.variant.barcodes[0]?.code ?? activeUnit.variant.sku,
                          productName: activeUnit.variant.product.name,
                          grade,
                        },
                      ])
                    }
                  >
                    Etiketi Önizle (50×30 mm)
                  </button>
                </div>
              </div>
            </form>
          )}

          <div className="card flush">
            <div className="card-header">
              <h2>QC Bekleyen / İşlemdeki Cihazlar ({inspectingQueue.length})</h2>
              <span className="muted" style={{ fontSize: 12.5 }}>
                Yalnızca KK Yöneticisinin teslim aldığı cihazlar burada listelenir.
              </span>
            </div>
            <div style={{ overflowX: 'auto', width: '100%' }}>
              <table style={{ minWidth: 820 }}>
                <thead>
                  <tr>
                    <th>ERP Seri No</th>
                    <th>Ürün &amp; Kategori</th>
                    <th>Barkod</th>
                    <th>Teslim Eden → Alan</th>
                    <th>Teslim Alma Saati</th>
                    <th>Durum</th>
                    <th>İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {inspectingQueue.map((u) => (
                    <tr key={u.id}>
                      <td><span className="code-pill">{u.erpSerial}</span></td>
                      <td>
                        <Link to={`/urunler/${u.variant.product.id}`}>{u.variant.product.name}</Link>
                        {u.categoryPath && u.categoryPath.length > 0 && (
                          <CategoryPath categoryPath={u.categoryPath} style={{ marginTop: 2 }} />
                        )}
                      </td>
                      <td><span className="code-pill">{u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku}</span></td>
                      <td style={{ fontSize: 12 }}>
                        {u.latestTransfer ? (
                          <div>
                            <strong>{u.latestTransfer.handedOverByName ?? 'Depo'}</strong> ➔{' '}
                            <strong>{u.latestTransfer.acceptedByName ?? 'KK'}</strong>
                            <div className="muted" style={{ fontSize: 11 }}>{u.latestTransfer.transferNo}</div>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="muted" style={{ fontSize: 12 }}>
                        {fmt(u.qcStartedAt)}
                        {u.qcStartedBy ? ` · ${u.qcStartedBy.name}` : ''}
                      </td>
                      <td><span className="badge DRAFT">{UNIT_STATUS_TR[u.status] ?? u.status}</span></td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          {canWriteQc && (
                            <button
                              type="button"
                              className="sm primary"
                              disabled={busy}
                              onClick={() => startInspection(u.erpSerial)}
                            >
                              {u.status === 'QC_IN_PROGRESS' ? 'Muayeneye Devam Et' : 'Simülasyon: Okut'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="sm secondary"
                            onClick={() => setSelectedCardSerial(u.erpSerial)}
                            title="Muayene Kartı &amp; Teslim Zinciri"
                          >
                            📋 Kart
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!queueQ.isLoading && inspectingQueue.length === 0 && (
                    <tr>
                      <td colSpan={7} className="muted">
                        Muayene bekleyen cihaz yok. Önce "1. Depo → KK Teslim" sekmesinden teslim fişi onaylanmalıdır.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* ═══════════════ TAB 3: KK YÖNETİCİ & DEPOYA ÇIKIŞ ═══════════════ */}
      {tab === 'release' && (
        <>
          <div className="card flush">
            <div className="card-header">
              <h2>QC Tamamlanan — Çıkış Bekleyen Cihazlar ({awaitingReleaseQueue.length})</h2>
              <span className="muted" style={{ fontSize: 12.5 }}>
                KK Yöneticisi kaydı güncelleyebilir ve biten cihazları kısmi/tam çıkış fişiyle Depo Yöneticisine teslim eder.
              </span>
            </div>

            {canManageQc && (
              <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)', background: '#f8fafc' }}>
                <form onSubmit={addReleaseBySerial} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    placeholder="ERP Seri No / Barkod okutarak çıkış fişine ekleyin…"
                    value={releaseScanSerial}
                    onChange={(e) => setReleaseScanSerial(e.target.value)}
                    style={{ flex: 1, minWidth: 260, fontSize: 14, padding: '8px 12px' }}
                  />
                  <button type="submit" disabled={!releaseScanSerial.trim()}>
                    Okut / Listeye Ekle
                  </button>
                  <button
                    type="button"
                    onClick={printSelectedReleaseLabels}
                    disabled={selectedReleaseIds.length === 0}
                    title="Seçili cihazların güncel QC dereceli etiketlerini yazdırır"
                  >
                    🏷️ Seçili Etiketleri Yazdır ({selectedReleaseIds.length})
                  </button>
                </form>
              </div>
            )}

            <div style={{ overflowX: 'auto', width: '100%' }}>
              <table style={{ minWidth: canManageQc ? 1080 : 860 }}>
                <thead>
                  <tr>
                    {canManageQc && (
                      <th style={{ width: 34 }}>
                        <input
                          type="checkbox"
                          checked={
                            releasableUnits.length > 0 &&
                            selectedReleaseIds.length === releasableUnits.length
                          }
                          onChange={(e) =>
                            setSelectedReleaseIds(e.target.checked ? releasableUnits.map((u) => u.id) : [])
                          }
                        />
                      </th>
                    )}
                    <th style={{ whiteSpace: 'nowrap' }}>ERP Seri</th>
                    <th style={{ minWidth: 200 }}>Ürün &amp; Kategori</th>
                    <th style={{ whiteSpace: 'nowrap' }}>Giriş Fişi</th>
                    <th style={{ whiteSpace: 'nowrap', textAlign: 'center' }}>Derece</th>
                    <th style={{ minWidth: 140 }}>QC Yorumu</th>
                    <th style={{ whiteSpace: 'nowrap' }}>Eleman &amp; Saat</th>
                    {canManageQc && <th style={{ minWidth: 200 }}>Önerilen Yönlendirme</th>}
                    <th style={{ whiteSpace: 'nowrap', textAlign: 'right', minWidth: 150 }}>İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {awaitingReleaseQueue.map((u) => {
                    const lockedInRelease = Boolean(u.pendingRelease);
                    const dec = getDecision(u.id);
                    const bc = u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku;
                    return (
                      <tr key={u.id}>
                        {canManageQc && (
                          <td style={{ width: 34 }}>
                            <input
                              type="checkbox"
                              disabled={lockedInRelease}
                              checked={selectedReleaseIds.includes(u.id)}
                              onChange={() => toggleReleaseUnit(u.id)}
                            />
                          </td>
                        )}
                        <td style={{ whiteSpace: 'nowrap' }}><span className="code-pill">{u.erpSerial}</span></td>
                        <td style={{ minWidth: 200 }}>
                          <Link to={`/urunler/${u.variant.product.id}`}>{u.variant.product.name}</Link>
                          {u.categoryPath && u.categoryPath.length > 0 && (
                            <CategoryPath categoryPath={u.categoryPath} style={{ marginTop: 2 }} />
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>{u.latestTransfer ? <span className="code-pill">{u.latestTransfer.transferNo}</span> : '—'}</td>
                        <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                          <span className="badge ACTIVE" style={{ fontWeight: 800 }}>
                            {u.qcGrade ?? '—'}
                          </span>
                        </td>
                        <td style={{ fontSize: 13, maxWidth: 220, wordBreak: 'break-word' }}>{u.qcNotes || <span className="muted">—</span>}</td>
                        <td className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                          <div>{u.qcCompletedBy?.name ?? '—'}</div>
                          <div>{fmt(u.qcCompletedAt)}</div>
                        </td>
                        {canManageQc && (
                          <td style={{ minWidth: 200 }}>
                            {lockedInRelease ? (
                              <span className="badge DRAFT">Çıkış Fişinde: {u.pendingRelease?.releaseNo}</span>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxWidth: 230 }}>
                                <select
                                  value={dec.decision}
                                  onChange={(e) => setDecisionField(u.id, { decision: e.target.value })}
                                  style={{ fontSize: 12.5, padding: '4px 6px', width: '100%' }}
                                >
                                  {Object.entries(QC_RELEASE_DECISION_TR).map(([k, v]) => (
                                    <option key={k} value={k}>
                                      {v}
                                    </option>
                                  ))}
                                </select>
                                {(dec.decision === 'SERVICE_INTERNAL' || dec.decision === 'SERVICE_EXTERNAL') && (
                                  <input
                                    placeholder="Servis / arıza notu…"
                                    value={dec.issueDescription}
                                    onChange={(e) => setDecisionField(u.id, { issueDescription: e.target.value })}
                                    style={{ fontSize: 12, padding: '4px 6px', width: '100%' }}
                                  />
                                )}
                                {dec.decision === 'SERVICE_EXTERNAL' && (
                                  <input
                                    placeholder="Dış servis firması…"
                                    value={dec.externalVendor}
                                    onChange={(e) => setDecisionField(u.id, { externalVendor: e.target.value })}
                                    style={{ fontSize: 12, padding: '4px 6px', width: '100%' }}
                                  />
                                )}
                              </div>
                            )}
                          </td>
                        )}
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', gap: 6, justifyContent: 'flex-end', alignItems: 'center' }}>
                            {canManageQc && (
                              <button type="button" className="sm" onClick={() => openCorrect(u)}>
                                Düzenle
                              </button>
                            )}
                            <button
                              type="button"
                              className="sm"
                              onClick={() =>
                                setPrintLabels([
                                  {
                                    unitId: u.id,
                                    erpSerial: u.erpSerial,
                                    barcodeCode: bc,
                                    productName: u.variant.product.name,
                                    grade: u.qcGrade ?? undefined,
                                  },
                                ])
                              }
                            >
                              Etiket
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {!queueQ.isLoading && awaitingReleaseQueue.length === 0 && (
                    <tr>
                      <td colSpan={canManageQc ? 9 : 7} className="muted">
                        Çıkış bekleyen cihaz yok.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {canManageQc && releasableUnits.length > 0 && (
              <form
                onSubmit={submitRelease}
                style={{ padding: '14px 20px', borderTop: '1px solid var(--border)', background: '#f8fafc' }}
              >
                <div className="row" style={{ alignItems: 'flex-end' }}>
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Teslim Alan Kişi (Depo Yöneticisi) *</label>
                    <select value={receivedById} onChange={(e) => setReceivedById(e.target.value)} required>
                      <option value="">Depo Yöneticisi seçin…</option>
                      {whManagersQ.data?.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.fullName} ({s.roles.join(', ')})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Çıkış Notu (Opsiyonel)</label>
                    <input
                      value={releaseNote}
                      onChange={(e) => setReleaseNote(e.target.value)}
                      placeholder="Örn. Kısmi çıkış — hazır cihazlar…"
                    />
                  </div>
                  <div>
                    <button
                      className="primary"
                      disabled={busy || selectedReleaseIds.length === 0 || !receivedById}
                    >
                      Depoya Çıkış Fişi Oluştur ({selectedReleaseIds.length} adet)
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>

          {/* Gün Sonu Depoya İade (Kontrol Edilmemiş Ürünler) */}
          <div className="card" style={{ marginTop: 16 }}>
            <div className="card-header">
              <h2>🔄 Gün Sonu Depoya İade (Kontrol Edilmemiş Ürünler)</h2>
              <span className="muted" style={{ fontSize: 12 }}>
                KK personeli gün sonunda elinde kalan ürünleri okutup fiş açar; Depo Yöneticisi okutarak eski rafına geri kabul eder.
              </span>
            </div>
            <div style={{ padding: '14px 20px' }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 12 }}>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const code = returnSerialInput.trim();
                    if (!code) return;
                    try {
                      const card = await api<{ unit: { id: string; erpSerial: string } }>(`/qc/units/${encodeURIComponent(code)}/card`);
                      setReturnUnits((prev) =>
                        prev.some((u) => u.id === card.unit.id) ? prev : [...prev, { id: card.unit.id, erpSerial: card.unit.erpSerial }],
                      );
                      setReturnSerialInput('');
                      setError('');
                    } catch (err) {
                      setError((err as Error).message);
                    }
                  }}
                  style={{ display: 'flex', gap: 6, alignItems: 'center' }}
                >
                  <input
                    placeholder="İade edilecek ERP seri okutun…"
                    value={returnSerialInput}
                    onChange={(e) => setReturnSerialInput(e.target.value)}
                    style={{ width: 220, fontFamily: 'monospace' }}
                  />
                  <button type="submit" className="sm">Ekle</button>
                </form>

                <select
                  value={returnToUserId}
                  onChange={(e) => setReturnToUserId(e.target.value)}
                  style={{ minWidth: 200 }}
                >
                  <option value="">Depo Yöneticisi seçin…</option>
                  {(whManagersQ.data ?? []).map((u) => (
                    <option key={u.id} value={u.id}>{u.fullName}</option>
                  ))}
                </select>

                <button
                  type="button"
                  className="sm primary"
                  disabled={busy || returnUnits.length === 0 || !returnToUserId}
                  onClick={async () => {
                    setBusy(true);
                    setError('');
                    try {
                      await api('/qc/returns', {
                        method: 'POST',
                        body: JSON.stringify({
                          toUserId: returnToUserId,
                          unitIds: returnUnits.map((u) => u.id),
                        }),
                      });
                      setReturnUnits([]);
                      setSuccess('✓ Gün sonu depoya iade fişi oluşturuldu. Depo Yöneticisi okutarak teslim alabilir.');
                      qc.invalidateQueries({ queryKey: ['qc-returns'] });
                      invalidateAll();
                    } catch (err) {
                      setError((err as Error).message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Depoya İade Fişi Oluştur ({returnUnits.length})
                </button>
              </div>

              {returnUnits.length > 0 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                  {returnUnits.map((u) => (
                    <span key={u.id} className="badge neutral">
                      {u.erpSerial}{' '}
                      <button
                        type="button"
                        style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, marginLeft: 4 }}
                        onClick={() => setReturnUnits((prev) => prev.filter((x) => x.id !== u.id))}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {(returnsQ.data ?? []).length > 0 && (
                <div className="table-scroll" style={{ marginTop: 12 }}>
                  <table>
                    <thead>
                      <tr>
                        <th>İade Fişi No</th>
                        <th>Teslim Eden (KK)</th>
                        <th>Teslim Alan (Depo)</th>
                        <th>Ürünler</th>
                        <th>Durum</th>
                        <th>Depo Yöneticisi Okutma</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(returnsQ.data ?? []).map((r) => {
                        const scanned = returnScanMap[r.id] ?? [];
                        const allScanned = r.items.length > 0 && scanned.length >= r.items.length;
                        return (
                          <tr key={r.id}>
                            <td className="mono"><strong>{r.transferNo}</strong></td>
                            <td>{r.fromName}</td>
                            <td>{r.toName}</td>
                            <td style={{ fontSize: 12 }}>
                              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                {r.items.map((it) => {
                                  const cleanSerial = it.erpSerial.trim();
                                  const isDone =
                                    r.status === 'ACCEPTED' ||
                                    scanned.some((s) => s.trim().toUpperCase() === cleanSerial.toUpperCase());
                                  return (
                                    <span
                                      key={it.unitId}
                                      className="code-pill"
                                      style={{
                                        background: isDone ? '#dcfce7' : '#f1f5f9',
                                        color: isDone ? '#166534' : '#334155',
                                        borderColor: isDone ? '#86efac' : '#cbd5e1',
                                      }}
                                    >
                                      {isDone ? '✓ ' : ''}
                                      {cleanSerial}
                                      {it.locationCode ? ` (${it.locationCode})` : ''}
                                    </span>
                                  );
                                })}
                              </div>
                            </td>
                            <td>
                              <span className={`badge ${r.status === 'ACCEPTED' ? 'ACTIVE' : 'DRAFT'}`}>
                                {r.status === 'ACCEPTED' ? 'Depoya Alındı' : `Onay Bekliyor (${scanned.length}/${r.items.length})`}
                              </span>
                            </td>
                            <td>
                              {r.status === 'PENDING_ACCEPTANCE' && canHandover && r.toUserId === me.id ? (
                                <form
                                  onSubmit={async (e) => {
                                    e.preventDefault();
                                    const code = (returnAcceptInput[r.id] ?? '').trim().toUpperCase();
                                    if (!code) return;
                                    const matched = r.items.find(
                                      (it) => it.erpSerial.trim().toUpperCase() === code,
                                    );
                                    if (!matched) {
                                      playBeep(false);
                                      setError(`"${code}" bu iade fişinde yer almıyor!`);
                                      return;
                                    }
                                    const cleanSerial = matched.erpSerial.trim();
                                    if (scanned.some((s) => s.trim().toUpperCase() === cleanSerial.toUpperCase())) {
                                      playBeep(false);
                                      setError(`${cleanSerial} zaten okutuldu.`);
                                      setReturnAcceptInput((prev) => ({ ...prev, [r.id]: '' }));
                                      return;
                                    }
                                    playBeep(true);
                                    setError('');
                                    const next = [...scanned, cleanSerial];
                                    setReturnScanMap((prev) => ({ ...prev, [r.id]: next }));
                                    setReturnAcceptInput((prev) => ({ ...prev, [r.id]: '' }));
                                    if (next.length >= r.items.length) {
                                      await handleAcceptReturn(r);
                                    }
                                  }}
                                  style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}
                                >
                                  <input
                                    placeholder="ERP seri okutun…"
                                    value={returnAcceptInput[r.id] ?? ''}
                                    onChange={(e) => setReturnAcceptInput((prev) => ({ ...prev, [r.id]: e.target.value }))}
                                    style={{ width: 160, fontFamily: 'monospace' }}
                                  />
                                  <button type="submit" className="sm primary" disabled={busy}>
                                    Okut
                                  </button>
                                  <button
                                    type="button"
                                    className="sm primary"
                                    disabled={busy || !allScanned}
                                    onClick={() => handleAcceptReturn(r)}
                                    title={
                                      allScanned
                                        ? 'Tüm ERP serileri okutuldu, depoya geri kabul et'
                                        : `Önce fişteki tüm ERP serilerini okutun (${scanned.length}/${r.items.length})`
                                    }
                                  >
                                    İadeyi Onayla ({scanned.length}/{r.items.length})
                                  </button>
                                </form>
                              ) : (
                                <span className="muted" style={{ fontSize: 12 }}>
                                  {r.status === 'ACCEPTED' ? 'Tamamlandı' : 'Depo Yöneticisi Bekleniyor'}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Çıkış Fişleri Listesi */}
          <div className="card flush">
            <div className="card-header">
              <h2>KK → Depo Çıkış Fişleri</h2>
              <span className="muted" style={{ fontSize: 12.5 }}>
                Depo Yöneticisi teslim alırken her cihazın raf / servis / hurda kararını onaylar.
              </span>
            </div>
            <div style={{ overflowX: 'auto', width: '100%' }}>
              <table style={{ minWidth: 800 }}>
                <thead>
                  <tr>
                    <th>Çıkış Fişi No</th>
                    <th>Teslimat Tarihi &amp; Saati</th>
                    <th>Teslim Eden Kişi (KK)</th>
                    <th>Teslim Alan Kişi (Depo)</th>
                    <th>Teslim Adet</th>
                    <th>Durum</th>
                    <th>İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {releasesQ.data?.map((rel) => {
                    const isExp = expandedReleaseId === rel.id;
                    return (
                      <Fragment key={rel.id}>
                        <tr>
                          <td><span className="code-pill">{rel.releaseNo}</span></td>
                          <td className="muted" style={{ fontSize: 12.5 }}>{fmt(rel.releasedAt)}</td>
                          <td><strong>{rel.releasedBy?.name ?? '—'}</strong></td>
                          <td><strong>{rel.receivedBy?.name ?? '—'}</strong></td>
                          <td><strong>{rel.itemCount}</strong></td>
                          <td>
                            <span
                              className={`badge ${rel.status === 'ACCEPTED' ? 'ACTIVE' : rel.status === 'PENDING_ACCEPTANCE' ? 'DRAFT' : 'neutral'
                                }`}
                            >
                              {QC_RELEASE_STATUS_TR[rel.status] ?? rel.status}
                            </span>
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="sm"
                                onClick={() => setExpandedReleaseId(isExp ? null : rel.id)}
                              >
                                {isExp ? 'Gizle' : 'İncele'}
                              </button>
                              {rel.status === 'PENDING_ACCEPTANCE' && canHandover && (
                                <button
                                  type="button"
                                  className="sm primary"
                                  disabled={busy}
                                  onClick={() => handleAcceptRelease(rel)}
                                >
                                  Teslim Aldım (Onayla)
                                </button>
                              )}
                              {rel.status === 'PENDING_ACCEPTANCE' && canManageQc && (
                                <button
                                  type="button"
                                  className="sm"
                                  disabled={busy}
                                  onClick={() => handleCancelRelease(rel)}
                                >
                                  İptal
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {isExp && (
                          <tr key={`${rel.id}-detail`}>
                            <td colSpan={7} style={{ background: '#f8fafc', padding: '14px 18px' }}>
                              <div style={{ fontWeight: 600, marginBottom: 8 }}>
                                Çıkış Fişi İçeriği {rel.note ? `— Not: ${rel.note}` : ''}
                              </div>
                              <table style={{ background: '#fff' }}>
                                <thead>
                                  <tr>
                                    <th>ERP Seri</th>
                                    <th>Ürün</th>
                                    <th>Giriş Fişi</th>
                                    <th>Derece</th>
                                    <th>QC Yorumu</th>
                                    <th>Karar (KK / Depo Onayı)</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {rel.items.map((item) => {
                                    const ov = acceptOverrides[item.unitId];
                                    const currentDecision = ov?.decision ?? item.decision;
                                    return (
                                      <tr key={item.id}>
                                        <td><span className="code-pill">{item.erpSerial}</span></td>
                                        <td>{item.productName}</td>
                                        <td>{item.transferNo ? <span className="code-pill">{item.transferNo}</span> : '—'}</td>
                                        <td><strong>{item.grade}</strong></td>
                                        <td style={{ fontSize: 12.5 }}>{item.notes || '—'}</td>
                                        <td>
                                          {rel.status === 'PENDING_ACCEPTANCE' && canHandover ? (
                                            <select
                                              value={currentDecision}
                                              onChange={(e) =>
                                                setAcceptOverrides((prev) => ({
                                                  ...prev,
                                                  [item.unitId]: {
                                                    decision: e.target.value,
                                                    issueDescription: ov?.issueDescription ?? item.issueDescription ?? '',
                                                    externalVendor: ov?.externalVendor ?? item.externalVendor ?? '',
                                                  },
                                                }))
                                              }
                                              style={{ fontSize: 12.5, padding: '4px 6px' }}
                                            >
                                              {Object.entries(QC_RELEASE_DECISION_TR).map(([k, v]) => (
                                                <option key={k} value={k}>
                                                  {v}
                                                </option>
                                              ))}
                                            </select>
                                          ) : (
                                            <span className="badge neutral">
                                              {QC_RELEASE_DECISION_TR[item.decision] ?? item.decision}
                                            </span>
                                          )}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                  {!releasesQ.isLoading && (releasesQ.data?.length ?? 0) === 0 && (
                    <tr>
                      <td colSpan={7} className="muted">Henüz çıkış fişi oluşturulmamış.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* ═══════════════ TAB 4: MUAYENE GEÇMİŞİ ═══════════════ */}
      {tab === 'history' && (
        <div className="card flush">
          <div className="card-header">
            <h2>Tamamlanan QC Muayeneleri &amp; Yönetici Düzeltmeleri</h2>
          </div>
          <table>
            <thead>
              <tr>
                <th>ERP Seri No</th>
                <th>Ürün Adı</th>
                <th>Derece</th>
                <th>QC Yorumu</th>
                <th>Teslim Alma</th>
                <th>Tamamlanma</th>
                <th>Tür</th>
                <th>Muayene Eden</th>
                <th>Depo Teslim Zinciri</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {inspQ.data?.map((ins) => (
                <tr key={ins.id}>
                  <td><span className="code-pill">{ins.unit.erpSerial}</span></td>
                  <td><Link to={`/urunler/${ins.unit.variant.product.id}`}>{ins.unit.variant.product.name}</Link></td>
                  <td><strong>{ins.grade ?? '—'}</strong></td>
                  <td style={{ fontSize: 13 }}>{ins.notes || <span className="muted">—</span>}</td>
                  <td className="muted" style={{ fontSize: 12 }}>{fmt(ins.startedAt)}</td>
                  <td className="muted" style={{ fontSize: 12 }}>{fmt(ins.completedAt)}</td>
                  <td>
                    {ins.isCorrection ? (
                      <span className="badge DRAFT" title={ins.correctionReason ?? ''}>
                        Düzeltme{ins.correctionReason ? `: ${ins.correctionReason}` : ''}
                      </span>
                    ) : (
                      <span className="badge ACTIVE">İlk Muayene</span>
                    )}
                  </td>
                  <td><strong>{ins.inspectorName}</strong></td>
                  <td style={{ fontSize: 12 }}>
                    <div>Depodan: <strong>{ins.transfer?.handedOverByName ?? '—'}</strong></div>
                    <div>Depoya: <strong>{ins.release?.acceptedByName ?? '—'}</strong></div>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="sm secondary"
                      onClick={() => setSelectedCardSerial(ins.unit.erpSerial)}
                    >
                      📋 Muayene Kartı
                    </button>
                  </td>
                </tr>
              ))}
              {!inspQ.isLoading && (inspQ.data?.length ?? 0) === 0 && (
                <tr>
                  <td colSpan={10} className="muted">Henüz tamamlanmış QC kaydı yok.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'checkpoints' && canManageQc && (
        <div className="card">
          <div className="card-header">
            <h2>✅ Kalite Kontrol Checkpoint Şablonları</h2>
            <span className="muted" style={{ fontSize: 12.5 }}>
              Kategori ve markaya göre muayene ekranında çıkacak kontrol maddelerini tanımlayın.
            </span>
          </div>
          <div style={{ padding: '14px 20px' }}>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!cpTitle.trim()) return;
                setBusy(true);
                setError('');
                try {
                  if (editingCpId) {
                    await api(`/qc/checkpoints/${editingCpId}`, {
                      method: 'PATCH',
                      body: JSON.stringify({
                        title: cpTitle.trim(),
                        isRequired: cpRequired,
                      }),
                    });
                    setEditingCpId(null);
                    setSuccess('✓ Checkpoint şablonu güncellendi.');
                  } else {
                    await api('/qc/checkpoints', {
                      method: 'POST',
                      body: JSON.stringify({
                        title: cpTitle.trim(),
                        categoryId: cpCategoryId.trim() || null,
                        brandId: cpBrandId.trim() || null,
                        isRequired: cpRequired,
                      }),
                    });
                    setSuccess('✓ Yeni checkpoint şablonu eklendi.');
                  }
                  setCpTitle('');
                  qc.invalidateQueries({ queryKey: ['qc-checkpoints'] });
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
              style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 16 }}
            >
              <div className="field" style={{ flex: 2, minWidth: 220, marginBottom: 0 }}>
                <label>Kontrol Maddesi *</label>
                <input
                  placeholder="Örn: Cihaz açılıyor ve şarj oluyor mu?"
                  value={cpTitle}
                  onChange={(e) => setCpTitle(e.target.value)}
                />
              </div>
              <div className="field" style={{ minWidth: 180, marginBottom: 0 }}>
                <label>Kategori (Opsiyonel)</label>
                <select value={cpCategoryId} onChange={(e) => setCpCategoryId(e.target.value)}>
                  <option value="">Genel (Tüm Kategoriler)</option>
                  {(categoriesQ.data ?? []).map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ minWidth: 180, marginBottom: 0 }}>
                <label>Marka (Opsiyonel)</label>
                <select value={cpBrandId} onChange={(e) => setCpBrandId(e.target.value)}>
                  <option value="">Tüm Markalar</option>
                  {(brandsQ.data ?? []).map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginBottom: 6 }}>
                <input type="checkbox" checked={cpRequired} onChange={(e) => setCpRequired(e.target.checked)} />
                Zorunlu
              </label>
              <button type="submit" className="primary" disabled={busy || !cpTitle.trim()}>
                {editingCpId ? 'Güncelle' : '+ Checkpoint Ekle'}
              </button>
              {editingCpId && (
                <button
                  type="button"
                  className="sm"
                  onClick={() => {
                    setEditingCpId(null);
                    setCpTitle('');
                    setCpCategoryId('');
                    setCpBrandId('');
                    setCpRequired(true);
                  }}
                >
                  İptal
                </button>
              )}
            </form>

            <div style={{ marginBottom: 12 }}>
              <input
                placeholder="Kontrol maddesi, kategori veya marka adına göre ara…"
                value={cpSearch}
                onChange={(e) => setCpSearch(e.target.value)}
                style={{ maxWidth: 380 }}
              />
            </div>

            <div className="table-scroll" style={{ maxHeight: 480, overflowY: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Kontrol Maddesi</th>
                    <th>Kategori</th>
                    <th>Marka</th>
                    <th>Zorunlu</th>
                    <th>İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {(checkpointsQ.data ?? [])
                    .filter((cp) => {
                      const s = cpSearch.trim().toLowerCase();
                      if (!s) return true;
                      return (
                        cp.title.toLowerCase().includes(s) ||
                        (cp.categoryName ?? '').toLowerCase().includes(s) ||
                        (cp.brandName ?? '').toLowerCase().includes(s)
                      );
                    })
                    .map((cp) => (
                      <tr key={cp.id}>
                        <td><strong>{cp.title}</strong></td>
                        <td style={{ fontSize: 12.5 }}>{cp.categoryName ?? 'Genel (Tümü)'}</td>
                        <td style={{ fontSize: 12.5 }}>{cp.brandName ?? 'Tümü'}</td>
                        <td>{cp.isRequired ? 'Evet' : 'Opsiyonel'}</td>
                        <td>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button
                              type="button"
                              className="sm"
                              disabled={busy}
                              onClick={() => {
                                setEditingCpId(cp.id);
                                setCpTitle(cp.title);
                                setCpCategoryId(cp.categoryId ?? '');
                                setCpBrandId(cp.brandId ?? '');
                                setCpRequired(cp.isRequired);
                              }}
                            >
                              Düzenle
                            </button>
                            <button
                              type="button"
                              className="sm danger"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                try {
                                  await api(`/qc/checkpoints/${cp.id}`, { method: 'DELETE' });
                                  qc.invalidateQueries({ queryKey: ['qc-checkpoints'] });
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              Sil
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'spare-parts' && (
        <div style={{ display: 'grid', gap: 16 }}>
          {/* Zimmetimdeki Sarf Malzemeler */}
          <div className="card">
            <div className="card-header">
              <h2>🎒 Zimmetimdeki Sarf Malzemeler</h2>
              <button type="button" className="sm" onClick={() => myConsumablesQ.refetch()}>Yenile</button>
            </div>
            {(myConsumablesQ.data ?? []).length === 0 ? (
              <div className="muted" style={{ fontSize: 12.5 }}>Henüz üzerinize zimmetlenmiş sarf malzemesi bulunmuyor.</div>
            ) : (
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                {(myConsumablesQ.data ?? []).map((mc) => (
                  <div
                    key={mc.id}
                    style={{
                      padding: '8px 12px',
                      borderRadius: 8,
                      border: `1px solid ${mc.quantityAvailable <= mc.lowStockThreshold ? '#fca5a5' : 'var(--border)'}`,
                      background: mc.quantityAvailable <= mc.lowStockThreshold ? '#fef2f2' : '#f8fafc',
                      minWidth: 160,
                    }}
                  >
                    <div style={{ fontSize: 11, color: '#64748b' }}>{mc.code}</div>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>{mc.name}</div>
                    <div style={{ marginTop: 4, fontSize: 12.5 }}>
                      Kalan: <strong>{mc.quantityAvailable}</strong> {mc.unit}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Genel Sarf Malzemeleri & Personel Zimmet Yönetimi */}
          <div className="card flush">
            <div className="card-header">
              <h2>🧴 Genel Sarf Malzemeleri &amp; Personel Zimmetleri ({consumablesQ.data?.items.length ?? 0})</h2>
              <button type="button" className="sm" onClick={() => consumablesQ.refetch()}>Yenile</button>
            </div>
            {canManageQc && (
              <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--border)', display: 'grid', gap: 10 }}>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!newConsumable.name.trim()) return;
                    try {
                      await api('/qc/consumables', {
                        method: 'POST',
                        body: JSON.stringify(newConsumable),
                      });
                      setSuccess(`✓ ${newConsumable.name} sarf malzemesi eklendi.`);
                      setNewConsumable({ name: '', code: '', unit: 'ADET', quantity: 10 });
                      qc.invalidateQueries({ queryKey: ['qc-consumables'] });
                    } catch (err) {
                      setError((err as Error).message);
                    }
                  }}
                  style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
                >
                  <strong style={{ fontSize: 12.5, minWidth: 140 }}>+ Yeni Sarf Tanımla:</strong>
                  <input
                    placeholder="Malzeme Adı (örn. Etiket, Etiket Sökücü)"
                    value={newConsumable.name}
                    onChange={(e) => setNewConsumable((p) => ({ ...p, name: e.target.value }))}
                    style={{ minWidth: 200 }}
                  />
                  <input
                    placeholder="Kod (örn. ETIKET)"
                    value={newConsumable.code}
                    onChange={(e) => setNewConsumable((p) => ({ ...p, code: e.target.value }))}
                    style={{ width: 120 }}
                  />
                  <select
                    value={newConsumable.unit}
                    onChange={(e) => setNewConsumable((p) => ({ ...p, unit: e.target.value }))}
                    style={{ width: 100 }}
                  >
                    <option value="ADET">ADET</option>
                    <option value="ŞİŞE">ŞİŞE</option>
                    <option value="RULO">RULO</option>
                    <option value="KUTU">KUTU</option>
                  </select>
                  <input
                    type="number"
                    min={0}
                    placeholder="Başlangıç Stok"
                    value={newConsumable.quantity}
                    onChange={(e) => setNewConsumable((p) => ({ ...p, quantity: Number(e.target.value) }))}
                    style={{ width: 100 }}
                  />
                  <button type="submit" className="sm primary">Ekle</button>
                </form>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!assignConsumable.consumableId || !assignConsumable.targetUserId) return;
                    try {
                      await api('/qc/consumables/assign', {
                        method: 'POST',
                        body: JSON.stringify(assignConsumable),
                      });
                      setSuccess('✓ Sarf malzemesi personele zimmetlendi.');
                      qc.invalidateQueries({ queryKey: ['qc-consumables'] });
                      qc.invalidateQueries({ queryKey: ['qc-my-consumables'] });
                    } catch (err) {
                      setError((err as Error).message);
                    }
                  }}
                  style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
                >
                  <strong style={{ fontSize: 12.5, minWidth: 140 }}>👤 Personele Zimmetle:</strong>
                  <select
                    value={assignConsumable.consumableId}
                    onChange={(e) => setAssignConsumable((p) => ({ ...p, consumableId: e.target.value }))}
                    style={{ minWidth: 180 }}
                  >
                    <option value="">Sarf Malzeme Seçin…</option>
                    {(consumablesQ.data?.items ?? []).map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.name} (Ana Stok: {it.mainStockQty} {it.unit})
                      </option>
                    ))}
                  </select>
                  <select
                    value={assignConsumable.targetUserId}
                    onChange={(e) => setAssignConsumable((p) => ({ ...p, targetUserId: e.target.value }))}
                    style={{ minWidth: 180 }}
                  >
                    <option value="">Personel Seçin…</option>
                    {(consumablesQ.data?.staffUsers ?? []).map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName} ({u.email})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    value={assignConsumable.quantity}
                    onChange={(e) => setAssignConsumable((p) => ({ ...p, quantity: Number(e.target.value) }))}
                    style={{ width: 90 }}
                  />
                  <button type="submit" className="sm primary">Zimmetle</button>
                </form>
              </div>
            )}
            <div className="table-scroll" style={{ maxHeight: 340, overflowY: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Kod</th>
                    <th>Malzeme Adı</th>
                    <th>Ana Depo Stoğu</th>
                    <th>Personel Zimmetleri</th>
                    {canManageQc && <th>Stok Ekle</th>}
                  </tr>
                </thead>
                <tbody>
                  {(consumablesQ.data?.items ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={canManageQc ? 5 : 4} className="muted">Henüz genel sarf malzemesi tanımlanmamış.</td>
                    </tr>
                  ) : (
                    (consumablesQ.data?.items ?? []).map((it) => (
                      <tr key={it.id}>
                        <td className="mono">{it.code}</td>
                        <td><strong>{it.name}</strong></td>
                        <td>{it.mainStockQty} {it.unit}</td>
                        <td>
                          {it.staffInventories.length === 0 ? (
                            <span className="muted">Zimmet yok</span>
                          ) : (
                            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                              {it.staffInventories.map((si) => (
                                <span key={si.id} className="badge ACTIVE" style={{ fontSize: 11 }}>
                                  {si.userName}: {si.quantityAvailable} {it.unit}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        {canManageQc && (
                          <td>
                            <button
                              type="button"
                              className="sm"
                              onClick={async () => {
                                const raw = await prompt({
                                  title: 'Ana Stok Ekle',
                                  message: `${it.name} için eklenecek ana stok adedini girin:`,
                                  defaultValue: '10',
                                  placeholder: 'Adet',
                                  required: true,
                                  confirmLabel: 'Stok Ekle',
                                });
                                if (raw === null) return;
                                const qty = Number(raw);
                                if (!qty || qty <= 0) {
                                  setError('Geçerli ve sıfırdan büyük bir adet girin.');
                                  return;
                                }
                                await api('/qc/consumables', {
                                  method: 'POST',
                                  body: JSON.stringify({ consumableId: it.id, quantity: qty }),
                                });
                                setSuccess(`✓ ${it.name} için ${qty} ${it.unit} ana stok eklendi.`);
                                qc.invalidateQueries({ queryKey: ['qc-consumables'] });
                              }}
                            >
                              + Stok Ekle
                            </button>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="toolbar" style={{ marginBottom: 0 }}>
            <input
              placeholder="EAN / Barkod, SKU, Ürün adı, Parça kodu veya Parça adı ile ara…"
              value={spareSearch}
              onChange={(e) => setSpareSearch(e.target.value)}
              style={{ flex: 1, maxWidth: 480 }}
            />
          </div>

          <div className="card flush">
            <div className="card-header">
              <h2>♻️ Sarf / Kurtarılan Parça Stoğu ({sparePartsQ.data?.stocks.length ?? 0})</h2>
              <button type="button" className="sm" onClick={() => sparePartsQ.refetch()}>Yenile</button>
            </div>
            <div className="table-scroll" style={{ maxHeight: 480, overflowY: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Ürün (SKU / EAN)</th>
                    <th>Parça Kodu</th>
                    <th>Parça Adı</th>
                    <th>Raf / Konum</th>
                    <th>Mevcut Adet</th>
                    <th>Birim Değer (₺)</th>
                  </tr>
                </thead>
                <tbody>
                  {(sparePartsQ.data?.stocks ?? [])
                    .filter((st) => {
                      const q = spareSearch.trim().toLowerCase();
                      if (!q) return true;
                      const prod = st.schemaPart.schema.product;
                      const skus = (prod.variants ?? []).map((v) => v.sku.toLowerCase());
                      const eans = (prod.variants ?? []).flatMap((v) => v.barcodes.map((b) => b.code.toLowerCase()));
                      return (
                        prod.name.toLowerCase().includes(q) ||
                        st.schemaPart.partCode.toLowerCase().includes(q) ||
                        st.schemaPart.partName.toLowerCase().includes(q) ||
                        skus.some((s) => s.includes(q)) ||
                        eans.some((e) => e.includes(q))
                      );
                    })
                    .map((st) => {
                      const firstVar = st.schemaPart.schema.product.variants?.[0];
                      const sku = firstVar?.sku;
                      const ean = firstVar?.barcodes?.[0]?.code;
                      return (
                        <tr key={st.id}>
                          <td>
                            <div>{st.schemaPart.schema.product.name}</div>
                            {(sku || ean) && (
                              <div className="muted mono" style={{ fontSize: 11 }}>
                                {sku ? `SKU: ${sku}` : ''}{sku && ean ? ' · ' : ''}{ean ? `EAN: ${ean}` : ''}
                              </div>
                            )}
                          </td>
                          <td className="mono"><strong>{st.schemaPart.partCode}</strong></td>
                          <td>{st.schemaPart.partName}</td>
                          <td className="mono">{st.warehouseLocation}</td>
                          <td><span className="badge ACTIVE">{st.quantityAvailable}</span></td>
                          <td>
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                              <span className="mono">{Number(st.averageUnitValue ?? 0).toFixed(2)} ₺</span>
                              {canManageQc && (
                                <button
                                  type="button"
                                  className="sm"
                                  disabled={busy}
                                  onClick={async () => {
                                    const valStr = await prompt({
                                      title: 'Birim Maliyet Güncelle',
                                      message: `${st.schemaPart.partName} (${st.schemaPart.partCode}) için birim maliyeti (₺) girin:`,
                                      defaultValue: String(Number(st.averageUnitValue ?? 0)),
                                      placeholder: '0.00',
                                      required: true,
                                      confirmLabel: 'Güncelle',
                                    });
                                    if (valStr === null) return;
                                    const unitValue = Number(valStr.replace(',', '.'));
                                    if (Number.isNaN(unitValue) || unitValue < 0) {
                                      setError('Geçerli bir tutar girin');
                                      return;
                                    }
                                    setBusy(true);
                                    try {
                                      await api(`/qc/spare-parts/${st.id}/cost`, {
                                        method: 'PATCH',
                                        body: JSON.stringify({ unitValue }),
                                      });
                                      setSuccess('✓ Birim maliyet güncellendi.');
                                      qc.invalidateQueries({ queryKey: ['qc-spare-parts'] });
                                    } catch (err) {
                                      setError((err as Error).message);
                                    } finally {
                                      setBusy(false);
                                    }
                                  }}
                                >
                                  Değerle
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  {(sparePartsQ.data?.stocks ?? []).length === 0 && (
                    <tr><td colSpan={6} className="muted">Henüz kurtarılmış sarf parça stoğu bulunmuyor.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card flush">
            <div className="card-header">
              <h2>🔧 Parça Bekleyen Ürünler ({sparePartsQ.data?.deficiencies.length ?? 0})</h2>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>ERP Seri</th>
                    <th>Ürün</th>
                    <th>Eksik Parça</th>
                    <th>Sarf Stok (Uyumlu Dahil)</th>
                    <th>Tarih</th>
                    <th>İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {(sparePartsQ.data?.deficiencies ?? [])
                    .filter((d) => {
                      const q = spareSearch.trim().toLowerCase();
                      if (!q) return true;
                      const prod = d.missingPart.schema.product;
                      const skus = (prod.variants ?? []).map((v) => v.sku.toLowerCase());
                      const eans = (prod.variants ?? []).flatMap((v) => v.barcodes.map((b) => b.code.toLowerCase()));
                      return (
                        (d.unitErpSerial ?? '').toLowerCase().includes(q) ||
                        prod.name.toLowerCase().includes(q) ||
                        d.missingPart.partCode.toLowerCase().includes(q) ||
                        d.missingPart.partName.toLowerCase().includes(q) ||
                        skus.some((s) => s.includes(q)) ||
                        eans.some((e) => e.includes(q))
                      );
                    })
                    .map((d) => {
                      const avail = d.totalAvailableStock ?? d.missingPart.stocks.reduce((s, x) => s + x.quantityAvailable, 0);
                      return (
                        <tr key={d.id}>
                          <td className="mono"><strong>{d.unitErpSerial ?? d.unitId.slice(0, 8)}</strong></td>
                          <td>{d.missingPart.schema.product.name}</td>
                          <td><strong>{d.missingPart.partCode}</strong> — {d.missingPart.partName}</td>
                          <td>
                            <span className={`badge ${avail > 0 ? 'ACTIVE' : 'DRAFT'}`}>
                              {avail > 0 ? `${avail} adet mevcut` : 'Stokta yok'}
                            </span>
                          </td>
                          <td style={{ fontSize: 12 }}>{new Date(d.createdAt).toLocaleString('tr-TR')}</td>
                          <td>
                            <button
                              type="button"
                              className="sm primary"
                              disabled={busy || avail <= 0}
                              onClick={async () => {
                                setBusy(true);
                                setError('');
                                try {
                                  await api(`/qc/deficiencies/${d.id}/fulfill`, { method: 'POST' });
                                  setSuccess('✓ Eksik parça sarf stoğundan (veya uyumlu muadilinden) düşüldü ve ürün tamir edildi!');
                                  qc.invalidateQueries({ queryKey: ['qc-spare-parts'] });
                                } catch (err) {
                                  setError((err as Error).message);
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              Tamamla / Kullan
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  {(sparePartsQ.data?.deficiencies ?? []).length === 0 && (
                    <tr><td colSpan={6} className="muted">Parça bekleyen ürün bulunmuyor.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card flush">
            <div className="card-header">
              <h2>📋 Sarf Parça Hareket Geçmişi ({sparePartsQ.data?.transactions?.length ?? 0})</h2>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>İşlem</th>
                    <th>Ürün</th>
                    <th>Parça</th>
                    <th>Adet</th>
                    <th>Not</th>
                    <th>Tarih</th>
                  </tr>
                </thead>
                <tbody>
                  {(sparePartsQ.data?.transactions ?? []).map((tx) => (
                    <tr key={tx.id}>
                      <td>
                        <span className={`badge ${tx.transactionType === 'SALVAGE_IN' ? 'ACTIVE' : 'DRAFT'}`}>
                          {tx.transactionType === 'SALVAGE_IN' ? '♻️ Hurda Kurtarma' : '🔧 Tamir Kullanımı'}
                        </span>
                      </td>
                      <td>{tx.schemaPart.schema.product.name}</td>
                      <td><strong>{tx.schemaPart.partCode}</strong> — {tx.schemaPart.partName}</td>
                      <td>{tx.quantity}</td>
                      <td style={{ fontSize: 12 }}>{tx.note ?? '—'}</td>
                      <td style={{ fontSize: 12 }}>{new Date(tx.createdAt).toLocaleString('tr-TR')}</td>
                    </tr>
                  ))}
                  {(sparePartsQ.data?.transactions ?? []).length === 0 && (
                    <tr><td colSpan={6} className="muted">Henüz sarf parça hareketi bulunmuyor.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h2>🔗 Ortak Parça Uyumluluk Grupları ({compatGroupsQ.data?.length ?? 0})</h2>
            </div>
            <div style={{ padding: '14px 20px' }}>
              {canManageQc && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!compatGroupName.trim()) return;
                    setBusy(true);
                    try {
                      await api('/qc/compatibility-groups', {
                        method: 'POST',
                        body: JSON.stringify({ groupName: compatGroupName.trim() }),
                      });
                      setCompatGroupName('');
                      setSuccess('✓ Ortak parça uyumluluk grubu oluşturuldu.');
                      qc.invalidateQueries({ queryKey: ['qc-compat-groups'] });
                    } catch (err) {
                      setError((err as Error).message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                  style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}
                >
                  <input
                    placeholder="Örn: Karcher SC3 Standart Su Kapağı Grubu"
                    value={compatGroupName}
                    onChange={(e) => setCompatGroupName(e.target.value)}
                    style={{ flex: 1, minWidth: 240 }}
                  />
                  <button type="submit" className="sm primary" disabled={busy || !compatGroupName.trim()}>
                    + Grup Oluştur
                  </button>
                </form>
              )}
              {(compatGroupsQ.data ?? []).length === 0 ? (
                <div className="muted" style={{ fontSize: 13 }}>Henüz ortak parça uyumluluk grubu tanımlanmamış.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {(compatGroupsQ.data ?? []).map((g) => (
                    <div key={g.id} style={{ padding: '10px 12px', borderRadius: 6, border: '1px solid var(--border)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                        <div>
                          <strong>{g.groupName}</strong>{' '}
                          <span className="muted" style={{ fontSize: 12 }}>({g.parts.length} bağlı parça)</span>
                        </div>
                        {canManageQc && (
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <select
                              value={compatLinkPartId[g.id] ?? ''}
                              onChange={(e) => setCompatLinkPartId((prev) => ({ ...prev, [g.id]: e.target.value }))}
                              style={{ maxWidth: 280 }}
                            >
                              <option value="">Bu gruba parça bağla…</option>
                              {(sparePartsQ.data?.stocks ?? []).map((st) => (
                                <option key={st.schemaPart.id} value={st.schemaPart.id}>
                                  {st.schemaPart.schema.product.name} [{st.schemaPart.partCode} - {st.schemaPart.partName}]
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="sm primary"
                              disabled={busy || !(compatLinkPartId[g.id] ?? '')}
                              onClick={async () => {
                                const partId = compatLinkPartId[g.id];
                                if (!partId) return;
                                setBusy(true);
                                try {
                                  await api(`/qc/compatibility-groups/${g.id}/link-part`, {
                                    method: 'POST',
                                    body: JSON.stringify({ schemaPartId: partId }),
                                  });
                                  setCompatLinkPartId((prev) => ({ ...prev, [g.id]: '' }));
                                  setSuccess('✓ Parça uyumluluk grubuna bağlandı.');
                                  qc.invalidateQueries({ queryKey: ['qc-compat-groups'] });
                                } catch (err) {
                                  setError((err as Error).message);
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              + Bağla
                            </button>
                          </div>
                        )}
                      </div>
                      {g.parts.length > 0 && (
                        <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          {g.parts.map((p) => (
                            <span key={p.schemaPart.id} className="badge neutral" style={{ fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              {p.schemaPart.schema.product.name} [{p.schemaPart.partCode} - {p.schemaPart.partName}]
                              {canManageQc && (
                                <button
                                  type="button"
                                  style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, fontWeight: 700 }}
                                  onClick={async () => {
                                    setBusy(true);
                                    try {
                                      await api(`/qc/compatibility-groups/${g.id}/unlink-part/${p.schemaPart.id}`, { method: 'DELETE' });
                                      qc.invalidateQueries({ queryKey: ['qc-compat-groups'] });
                                    } finally {
                                      setBusy(false);
                                    }
                                  }}
                                >
                                  ×
                                </button>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* KK Yöneticisi Kayıt Güncelleme Modalı */}
      {correctingUnit && (
        <div className="modal-backdrop" onClick={() => setCorrectingUnit(null)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submitCorrection}>
            <h2>QC Kaydını Güncelle (Düzeltme) — {correctingUnit.erpSerial}</h2>
            <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
              {correctingUnit.variant.product.name}. Eski kayıt silinmez; düzeltme kaydı eklenir. Derece değişirse yeni etiket yazdırılır.
            </p>
            <QcGradeFields value={corrGrade} onChange={setCorrGrade} idPrefix="qc-correct" />
            <div className="field">
              <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>QC Yorumu * (Zorunlu, En fazla {QC_NOTE_MAX_WORDS} kelime)</span>
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    color: countQcWords(corrNotes) > QC_NOTE_MAX_WORDS ? '#dc2626' : '#475569',
                  }}
                >
                  {countQcWords(corrNotes)} / {QC_NOTE_MAX_WORDS} kelime
                </span>
              </label>
              <textarea required rows={3} value={corrNotes} onChange={(e) => setCorrNotes(e.target.value)} />
            </div>
            <div className="field">
              <label>
                Garanti Numarası {checkUnitWarrantyRequired(correctingUnit) ? '* (Zorunlu · Bu ERP Seriye Özel)' : '(Opsiyonel)'}
              </label>
              <input
                className="mono"
                required={checkUnitWarrantyRequired(correctingUnit)}
                value={corrWarrantyNumber}
                onChange={(e) => setCorrWarrantyNumber(e.target.value)}
                placeholder="Garanti numarası…"
              />
            </div>
            <div className="field">
              <label>
                Düzeltme Gerekçesi {corrGrade !== correctingUnit.qcGrade ? '* (Derece değişiyor)' : '(Opsiyonel)'}
              </label>
              <input
                required={corrGrade !== correctingUnit.qcGrade}
                value={corrReason}
                onChange={(e) => setCorrReason(e.target.value)}
                placeholder="Örn. Yeniden kontrol sonrası derece B olarak güncellendi…"
              />
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setCorrectingUnit(null)}>
                Vazgeç
              </button>
              <button className="primary" disabled={busy}>
                {busy ? 'Kaydediliyor…' : 'Düzeltme Kaydını Kaydet'}
              </button>
            </div>
          </form>
        </div>
      )}

      {printLabels && <LabelPrintModal labels={printLabels} onClose={() => setPrintLabels(null)} />}
      {selectedCardSerial && (
        <QcCardModal identifier={selectedCardSerial} onClose={() => setSelectedCardSerial(null)} />
      )}

      {reassignOpen && activeUnit && (
        <div className="modal-backdrop" onClick={() => !reassignBusy && setReassignOpen(false)}>
          <form className="modal-card" style={{ maxWidth: 640 }} onSubmit={submitReassignVariant} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 style={{ margin: 0, fontSize: 16 }}>
                🔄 Ürün / EAN / SKU Değiştir — <span className="code-pill">{activeUnit.erpSerial}</span>
              </h3>
              <button
                type="button"
                className="btn-icon"
                onClick={() => !reassignBusy && setReassignOpen(false)}
              >
                ✕
              </button>
            </div>
            <p className="muted" style={{ fontSize: 12.5, marginTop: 0 }}>
              Kutu içinden farklı renk/model ürün çıkarsa doğru kutuya bu ERP seri etiketini yapıştırıp yeni EAN/SKU ile eşleştirin. ERP seri no aynı kalır; değişiklik ve yorum kayıt altına alınır.
            </p>
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 6,
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border)',
                marginBottom: 12,
                fontSize: 12.5,
              }}
            >
              <strong>Mevcut Kayıt:</strong> {activeUnit.variant.product.name} ·{' '}
              <span className="code-pill">{activeUnit.variant.sku}</span> /{' '}
              <span className="code-pill">{activeUnit.barcodeCode ?? activeUnit.variant.barcodes[0]?.code ?? activeUnit.variant.sku}</span>
            </div>

            <div className="field">
              <label>Yeni Ürün EAN / Barkod, SKU veya Ürün Adı Ara *</label>
              <input
                autoFocus
                value={reassignQuery}
                onChange={(e) => {
                  setSelectedTargetVariant(null);
                  void searchReassignVariants(e.target.value);
                }}
                placeholder="Örn. yeni EAN barkodu okutun, SKU veya 'Huawei Siyah' yazın…"
              />
              {reassignSearching && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>Katalogda aranıyor…</div>}
              {reassignResults.length > 0 && (
                <div
                  style={{
                    marginTop: 6,
                    maxHeight: 200,
                    overflowY: 'auto',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                  }}
                >
                  {reassignResults.map((v) => {
                    const isSel = selectedTargetVariant?.variantId === v.variantId;
                    return (
                      <button
                        key={v.variantId}
                        type="button"
                        onClick={() => setSelectedTargetVariant(v)}
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          padding: '8px 10px',
                          border: 'none',
                          borderBottom: '1px solid var(--border)',
                          background: isSel ? '#eff6ff' : '#fff',
                          cursor: 'pointer',
                        }}
                      >
                        {v.imageUrl && (
                          <img
                            src={v.imageUrl}
                            alt={v.productName}
                            style={{ width: 32, height: 32, objectFit: 'contain', borderRadius: 4, border: '1px solid var(--border)', background: '#fff' }}
                          />
                        )}
                        <div style={{ flex: 1 }}>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>{v.productName}</div>
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            SKU: <span className="code-pill">{v.sku}</span> · Barkod: <span className="code-pill">{v.primaryBarcode}</span>
                          </div>
                        </div>
                        {isSel && <span className="badge ACTIVE">Seçildi</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {selectedTargetVariant && (
              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: 6,
                  background: '#ecfdf5',
                  border: '1px solid #86efac',
                  marginBottom: 12,
                  fontSize: 12.5,
                }}
              >
                <strong>Yeni Eşleşme:</strong> {selectedTargetVariant.productName} ·{' '}
                <span className="code-pill">{selectedTargetVariant.sku}</span> /{' '}
                <span className="code-pill">{selectedTargetVariant.primaryBarcode}</span>
              </div>
            )}

            <div className="field">
              <label>Değişiklik Yorumu * (Zorunlu, En az 5 karakter)</label>
              <textarea
                required
                minLength={5}
                rows={3}
                value={reassignReason}
                onChange={(e) => setReassignReason(e.target.value)}
                placeholder="Örn. Beyaz kutu açıldı, içinden siyah kulaklık çıktı. Siyah kutuya alınıp ERP etiketi yapıştırıldı ve siyah EAN ile eşleştirildi."
              />
            </div>

            <div className="modal-actions">
              <button type="button" onClick={() => setReassignOpen(false)} disabled={reassignBusy}>
                Vazgeç
              </button>
              <button
                className="primary"
                disabled={reassignBusy || reassignReason.trim().length < 5 || (!selectedTargetVariant && reassignQuery.trim().length < 2)}
              >
                {reassignBusy ? 'Kaydediliyor…' : '✓ EAN / SKU & Ürünü Güncelle'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
