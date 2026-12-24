import { useState } from 'react';
import { Image, Platform, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Ionicons } from '@expo/vector-icons';
import { Button, Card, Field, Screen, ScreenHeader, StateView, StatusPill, Text, useTheme } from '@drivx/ui';
import { DOCUMENT_LABELS, formatINR, gstComponentsFor, type DocumentType, type GstType } from '@drivx/domain';
import { useSession } from '../../features/auth/AuthProvider';
import { indiaDailySettlementCutoffReached, useDriverDues, useDriverProfile, type DriverDueRow } from '../../features/driver/profile';
import { payDriverDue, prepareDailyDriverSettlement } from '../../features/driver/payments';
import { submitDriverApplication } from '../../features/driver/onboarding';
import {
  ownDocumentUrl,
  useDriverDocuments,
  useUploadDriverDocument,
  type DriverDocumentView,
  type PickedAsset,
} from '../../features/driver/documents';

/**
 * The paperwork step that stands between a signed-up driver and their first
 * trip. Every row here is a real file in private storage plus a real metadata
 * document; nothing is marked uploaded until both writes come back.
 */
const CHECKLIST: {
  type: DocumentType;
  label: string;
  note: string;
  /** Photographs have no number to read off; the rest do. */
  asksNumber: boolean;
  twoSided: boolean;
}[] = [
  {
    type: 'driver_photograph',
    label: DOCUMENT_LABELS.driver_photograph,
    note: 'A clear front-facing photo. This is the face the customer is shown when you are assigned to them.',
    asksNumber: false,
    twoSided: false,
  },
  {
    type: 'photo_id',
    label: DOCUMENT_LABELS.photo_id,
    note: 'Upload clear photos of the front and reverse. Only the last four digits are kept.',
    asksNumber: true,
    twoSided: true,
  },
  {
    type: 'driving_licence',
    label: DOCUMENT_LABELS.driving_licence,
    note: 'Upload clear photos of the front and reverse. Include the commercial endorsement if issued after 2019.',
    asksNumber: true,
    twoSided: true,
  },
  {
    type: 'pan_card',
    label: DOCUMENT_LABELS.pan_card,
    note: 'Upload clear photos of the front and reverse. Only the last four digits are kept.',
    asksNumber: true,
    twoSided: true,
  },
];

const STATUS_COPY: Record<DriverDocumentView['status'], { label: string; tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger' }> = {
  not_uploaded: { label: 'not uploaded', tone: 'neutral' },
  incomplete: { label: 'needs both sides', tone: 'warning' },
  pending_review: { label: 'with the office', tone: 'warning' },
  approved: { label: 'approved', tone: 'success' },
  rejected: { label: 'rejected', tone: 'danger' },
  expired: { label: 'expired', tone: 'danger' },
  not_started: { label: 'not started', tone: 'neutral' },
  expiring_soon: { label: 'expiring soon', tone: 'warning' },
};

/**
 * What the platform charges this driver, row by row. Onboarding uses Cashfree;
 * the ledger changes only after the gateway webhook confirms payment.
 *
 * The amounts come from the driver's own `dues` rows rather than being computed
 * here, so the number on screen is the number on the record.
 */
function DuesCard({ documentsReady, missingDocuments, profile }: {
  documentsReady: boolean;
  missingDocuments: string[];
  profile: ReturnType<typeof useDriverProfile>['profile'];
}) {
  const theme = useTheme();
  const dues = useDriverDues();
  const [paying, setPaying] = useState(false);
  const [payingDueId, setPayingDueId] = useState<string | null>(null);
  const [paymentMessage, setPaymentMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const onboardingDue = dues.rows.find((row) => row.id === 'onboarding_fee' && row.status !== 'paid');

  async function payOnboarding() {
    const due = onboardingDue;
    if (!due || paying) return;
    setPaying(true);
    setPaymentMessage(null);
    const result = await payDriverDue(due.id);
    setPaying(false);
    setPaymentMessage(result.ok
      ? 'Cashfree checkout opened. After payment is confirmed, Submit now will appear here.'
      : result.message);
  }

  async function submitNow() {
    if (submitting) return;
    setSubmitting(true);
    const message = await submitDriverApplication();
    setSubmitting(false);
    setPaymentMessage(message);
  }

  async function payDue(row: DriverDueRow) {
    if (payingDueId) return;
    setPayingDueId(row.id);
    setPaymentMessage(null);
    const result = await payDriverDue(row.id);
    setPayingDueId(null);
    setPaymentMessage(result.ok
      ? `Cashfree checkout opened for ${formatINR(result.amountPaise)}. Your balance updates after Cashfree confirms payment.`
      : result.message);
  }

  async function payTodayAtEndOfDay() {
    if (payingDueId) return;
    setPayingDueId('daily-settlement');
    setPaymentMessage(null);
    const prepared = await prepareDailyDriverSettlement();
    if (!prepared.ok) {
      setPayingDueId(null);
      setPaymentMessage(prepared.message);
      return;
    }
    if (prepared.dueIds.length === 0) {
      setPayingDueId(null);
      setPaymentMessage('There is no unpaid balance for today.');
      return;
    }
    if (prepared.dueIds.length > 1) {
      setPayingDueId(null);
      setPaymentMessage('Today has more than one settlement entry. Pay each listed settlement below; each amount is shown separately.');
      return;
    }
    const result = await payDriverDue(prepared.dueIds[0]!);
    setPayingDueId(null);
    setPaymentMessage(result.ok
      ? `Cashfree checkout opened for the combined balance, ${formatINR(result.amountPaise)}. The ledger clears after Cashfree confirms payment.`
      : result.message);
  }

  if (dues.loading) {
    return (
      <Card tone="flat">
        <Text variant="caption" tone="muted">
          Checking your dues…
        </Text>
      </Card>
    );
  }

  if (dues.unreadable) {
    return (
      <Card tone="flat">
        <Text variant="bodyStrong" tone="default">
          Your dues
        </Text>
        <Text variant="caption" tone="muted">
          The ledger could not be read right now. Reopen this screen; if it stays unread, ask the
          office what stands against your name rather than assuming it is clear.
        </Text>
      </Card>
    );
  }

  if (dues.rows.length === 0) {
    return (
      <Card tone="flat">
        <Text variant="bodyStrong" tone="default">
          Your dues
        </Text>
        <Text variant="caption" tone="muted">
          Nothing is raised on your account yet. The onboarding fee appears here the moment your first
          document is filed, and a trip remittance row appears for each trip you complete.
        </Text>
      </Card>
    );
  }

  return (
    <Card tone="flat" style={{ gap: theme.spacing.sm }}>
      <View style={{ borderRadius: theme.radius.md, backgroundColor: theme.colors.surfaceMuted, padding: theme.spacing.sm, gap: theme.spacing.xxs }}>
        <Text variant="caption" tone="muted">Unpaid DrivX balance for the 10 PM close</Text>
        <Text variant="fare" tone="brand">{formatINR(dues.todayAccruedPaise)}</Text>
        <Text variant="caption" tone="muted">
          {indiaDailySettlementCutoffReached()
            ? 'Pay the combined balance now to resume new bookings.'
            : 'Pay an individual trip when you want, or pay whatever remains together at 10 PM IST.'}
        </Text>
      </View>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: theme.spacing.md,
        }}
      >
        <Text variant="bodyStrong" tone="default">
          Your dues
        </Text>
        {dues.todayAccruedPaise > 0 && !indiaDailySettlementCutoffReached() ? (
          <StatusPill label={`running ${formatINR(dues.todayAccruedPaise)}`} tone="info" />
        ) : dues.outstandingPaise > 0 ? (
          <StatusPill label={`to pay ${formatINR(dues.outstandingPaise)}`} tone="warning" />
        ) : (
          <StatusPill label="all cleared" tone="success" />
        )}
      </View>

      {dues.rows.filter((row) => !row.dailySettlementDueId).map((row) => (
        <DueRow
          key={row.id}
          row={row}
          onPay={() => void payDue(row)}
          paying={payingDueId === row.id}
          canPay={row.status === 'unpaid' && row.kind !== 'onboarding_fee'}
        />
      ))}

      {dues.todayAccruedPaise > 0 && indiaDailySettlementCutoffReached() ? (
        <Button
          label={payingDueId === 'daily-settlement' ? 'Preparing Cashfree checkout…' : `Pay combined balance · ${formatINR(dues.todayAccruedPaise)}`}
          appearance="primary"
          hoverEffect
          onPress={() => void payTodayAtEndOfDay()}
          loading={payingDueId === 'daily-settlement'}
          disabled={payingDueId !== null}
          fullWidth
        />
      ) : null}

      <Text variant="caption" tone="muted">
        {onboardingDue
          ? documentsReady
            ? 'Your one-time onboarding fee is still due. Pay it through Cashfree to submit your driver application.'
            : `Upload your photo, Aadhaar, driving licence and PAN card first. The one-time ${formatINR(onboardingDue.totalPaise)} Cashfree payment unlocks after they are saved.`
          : dues.outstandingPaise > 0
            ? 'Pay the listed DrivX balance through Cashfree to resume new bookings.'
            : dues.todayAccruedPaise > 0
            ? 'Your unpaid trip remittances are listed above. Pay a trip now, or settle the combined balance at 10 PM IST.'
              : profile?.verificationStatus === 'pending_review' && profile.applicationSubmittedAtMs !== null
            ? 'Your application is with Admin for verification. You can start receiving bookings after approval.'
            : profile?.verificationStatus === 'approved'
              ? 'Your driver profile is approved.'
              : documentsReady
                ? 'Payment is confirmed. Tap Submit now to send your documents to Admin for verification.'
                : 'Your onboarding fee is paid. Upload all four required documents, then submit them for Admin verification.'}
      </Text>
      {dues.rows.some((row) => row.id === 'onboarding_fee' && row.status !== 'paid') ? (
        <Button
          label={paying ? 'Opening Cashfree…' : documentsReady && onboardingDue ? `Pay ${formatINR(onboardingDue.totalPaise)}` : 'Upload all 4 documents first'}
          onPress={() => void payOnboarding()}
          disabled={paying || !documentsReady}
          accessibilityLabel={onboardingDue ? `Pay the one-time onboarding fee of ${formatINR(onboardingDue.totalPaise)} with Cashfree` : 'Pay onboarding fee with Cashfree'}
        />
      ) : null}
      {dues.rows.some((row) => row.id === 'onboarding_fee' && row.status === 'paid') &&
      profile && profile.applicationSubmittedAtMs === null && profile.verificationStatus !== 'approved' ? (
        <>
          {!documentsReady ? (
            <Text variant="caption" tone="warning">
              To submit, finish these documents first: {missingDocuments.join(', ') || 'check each upload status'}.
            </Text>
          ) : null}
          <Button
            label={submitting ? 'Submitting…' : documentsReady ? 'Submit now' : 'Upload all 4 documents first'}
            onPress={() => void submitNow()}
            disabled={submitting || !documentsReady}
          />
        </>
      ) : null}
      {paymentMessage ? <Text variant="caption" tone="muted">{paymentMessage}</Text> : null}
    </Card>
  );
}

function DueRow({ row, onPay, paying, canPay }: { row: DriverDueRow; onPay: () => void; paying: boolean; canPay: boolean }) {
  const theme = useTheme();
  const paid = row.status === 'paid';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const accruing = !paid && (row.kind === 'commission' || row.kind === 'speed_penalty' || row.kind === 'late_arrival_penalty') && row.settlementDay === today;
  const accruingBeforeCutoff = accruing && !indiaDailySettlementCutoffReached();
  const commissionTaxRows = row.kind === 'commission' && row.gstType
    ? gstLines('commission', row.gstPaise, row.gstRate, row.gstType)
    : [{ label: `${row.kind === 'commission' ? 'GST on commission' : 'GST'} (${Math.round(row.gstRate * 100)}%)`, paise: row.gstPaise }];
  const fareTaxRows = row.gstType
    ? gstLines('customer fare tax to remit', row.fareTaxPaise, row.fareTaxRate, row.gstType)
    : [{ label: `Customer fare GST (${Math.round(row.fareTaxRate * 100)}%) to remit`, paise: row.fareTaxPaise }];
  return (
    <View
      style={{
        borderTopWidth: theme.borderWidth.hairline,
        borderTopColor: theme.colors.border,
        paddingTop: theme.spacing.sm,
        gap: theme.spacing.xs,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: theme.spacing.md,
        }}
      >
        <Text variant="bodyStrong" tone="default">
          {row.title}
        </Text>
        <StatusPill label={paid ? 'paid' : accruingBeforeCutoff ? 'accruing today' : 'to pay'} tone={paid ? 'success' : accruingBeforeCutoff ? 'neutral' : 'warning'} />
      </View>

      <Text variant="caption" tone="muted">
        {row.kind === 'commission'
          ? `Trip remittance${
              row.rate === null ? '' : ` · ${Math.round(row.rate * 100)}% of the fare`
            }${row.bookingId ? ` · booking ${row.bookingId}` : ''}`
          : row.kind === 'daily_settlement'
            ? 'End-of-day total · commission and Admin-approved safety penalties'
            : row.kind === 'speed_penalty'
              ? `DrivX safety penalty · ${row.bookingId ? `trip ${row.bookingId}` : 'active trip'}`
              : row.kind === 'late_arrival_penalty'
                ? 'Late-start penalty'
                : 'Charged once, when you first file your papers'}
      </Text>

      <View style={{ gap: theme.spacing.xs }}>
      {row.kind === 'daily_settlement' ? <>
          <FeeLine label="Commission" value={formatINR(row.commissionPaise)} />
          <FeeLine label="Admin-approved speed penalties" value={formatINR(row.speedPenaltyPaise)} />
          <FeeLine label="Late-start penalties" value={formatINR(row.lateArrivalPenaltyPaise)} />
          {row.gstPaise > 0 ? <FeeLine label="Commission GST" value={formatINR(row.gstPaise)} /> : null}
          {row.fareTaxPaise > 0 ? <FeeLine label="Customer fare GST to remit" value={formatINR(row.fareTaxPaise)} /> : null}
          {row.childBreakdown.map((part) => <FeeLine key={`${part.bookingId ?? ''}-${part.title}`} label={`${part.title}${part.bookingId ? ` · ${part.bookingId}` : ''}`} value={formatINR(part.totalPaise)} />)}
        </> : <>
          <FeeLine
            label={row.kind === 'commission' ? `Commission (${Math.round((row.rate ?? 0) * 100)}%)` : row.kind === 'speed_penalty' ? 'Safety penalty' : row.kind === 'late_arrival_penalty' ? 'Late-start penalty' : 'Onboarding fee'}
            value={formatINR(row.basePaise)}
          />
          {row.kind === 'commission' ? commissionTaxRows.map((line) => <FeeLine key={line.label} label={line.label} value={formatINR(line.paise)} />) : null}
        </>}
        {row.kind === 'commission' ? <>
          {fareTaxRows.map((line) => <FeeLine key={line.label} label={line.label} value={formatINR(line.paise)} />)}
          {row.tdsPaise > 0 ? <FeeLine label={`Legacy TDS (${Math.round(row.tdsRate * 100)}%)`} value={formatINR(row.tdsPaise)} /> : null}
        </> : null}
        <FeeLine label="Total" value={formatINR(row.totalPaise)} strong />
      </View>

      {accruing ? <Text variant="caption" tone="muted">
        {indiaDailySettlementCutoffReached()
          ? 'This amount is now due. Pay trip by trip, or use the combined settlement button above for today’s total.'
          : 'This trip’s remittance is accumulating for your end-of-day settlement. You can pay it now, or leave it in today’s total for 10 PM IST.'}
      </Text> : null}

      {paid ? (
        <Text variant="caption" tone="muted">
          Collected{row.method ? ` as ${row.method === 'upi' ? 'UPI' : 'cash'}` : ''} by the office.
          You do not owe this again.
        </Text>
      ) : null}
      {!paid && canPay ? (
        <Button
          label={paying ? 'Opening Cashfree…' : row.kind === 'daily_settlement' ? `Pay combined balance · ${formatINR(row.totalPaise)}` : `Pay this trip now · ${formatINR(row.totalPaise)}`}
          onPress={onPay}
          loading={paying}
          disabled={paying}
          size="sm"
          appearance="primary"
          hoverEffect
        />
      ) : null}
    </View>
  );
}

function gstLines(prefix: string, amountPaise: number, rate: number, gstType: GstType) {
  const components = gstComponentsFor(amountPaise, gstType);
  if (gstType === 'intra_state') {
    const halfRate = (rate * 50).toFixed(Number.isInteger(rate * 50) ? 0 : 1);
    return [
      { label: `CGST on ${prefix} (${halfRate}%)`, paise: components.cgstPaise },
      { label: `SGST on ${prefix} (${halfRate}%)`, paise: components.sgstPaise },
    ];
  }
  const fullRate = (rate * 100).toFixed(Number.isInteger(rate * 100) ? 0 : 1);
  return [{ label: `IGST on ${prefix} (${fullRate}%)`, paise: components.igstPaise }];
}

function FeeLine({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.md }}>
      <Text variant={strong ? 'bodyStrong' : 'caption'} tone={strong ? 'default' : 'muted'}>
        {label}
      </Text>
      <Text variant={strong ? 'bodyStrong' : 'caption'} tone="default">
        {value}
      </Text>
    </View>
  );
}

export default function DriverDocuments() {
  const theme = useTheme();
  const { user } = useSession();
  const documents = useDriverDocuments();
  const { profile } = useDriverProfile();
  const upload = useUploadDriverDocument();
  const [openType, setOpenType] = useState<DocumentType | null>(null);
  const [numbers, setNumbers] = useState<Partial<Record<DocumentType, string>>>({});
  const [pickedSides, setPickedSides] = useState<Partial<Record<DocumentType, { front?: PickedAsset; back?: PickedAsset }>>>({});
  const [error, setError] = useState<string | null>(null);

  const rows = new Map((documents.data ?? []).map((row) => [row.type, row]));
  const documentsReady = CHECKLIST.every((item) => {
    const row = rows.get(item.type);
    return row?.hasFile === true && row.status === 'pending_review';
  });
  const missingDocuments = CHECKLIST
    .filter((item) => {
      const row = rows.get(item.type);
      return row?.hasFile !== true || row.status !== 'pending_review';
    })
    .map((item) => item.label);

  async function pick(item: (typeof CHECKLIST)[number], side: 'front' | 'back', from: 'library' | 'camera') {
    setError(null);
    let picked: ImagePicker.ImagePickerResult;
    try {
      // On web, open the picker directly from the tap to preserve browser activation.
      if (Platform.OS !== 'web') {
        const permission = from === 'camera'
          ? await ImagePicker.requestCameraPermissionsAsync()
          : await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
          setError(from === 'camera'
            ? 'Camera access was refused. Allow it in settings, or upload a photo from the gallery.'
            : 'Photo access was refused. Allow it in settings to upload a document.');
          return;
        }
      }
      const options: ImagePicker.ImagePickerOptions = {
        mediaTypes: ['images'],
        quality: 1,
        allowsEditing: false,
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      };
      picked = from === 'camera'
        ? await ImagePicker.launchCameraAsync(options)
        : await ImagePicker.launchImageLibraryAsync(options);
    } catch {
      setError('Could not open the camera or gallery. Check permissions and try again.');
      return;
    }
    if (picked.canceled || picked.assets.length === 0) return;

    const [asset] = picked.assets;
    if (!asset) return;
    const pickedAsset: PickedAsset = {
      uri: asset.uri,
      fileName: asset.fileName ?? `${item.type}-${side}`,
      mimeType: asset.mimeType ?? 'image/jpeg',
    };
    if (item.twoSided) {
      setPickedSides((current) => ({
        ...current,
        [item.type]: { ...current[item.type], [side]: pickedAsset },
      }));
      return;
    }
    try {
      await upload.mutateAsync({
        type: item.type,
        frontAsset: pickedAsset,
        number: item.asksNumber ? (numbers[item.type] ?? null) : null,
      });
      setOpenType(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The upload did not go through. Try again.');
    }
  }

  async function uploadBothSides(item: (typeof CHECKLIST)[number]) {
    const sides = pickedSides[item.type];
    if (!sides?.front || !sides.back) {
      setError('Choose both the front and back photos before uploading.');
      return;
    }
    setError(null);
    try {
      await upload.mutateAsync({
        type: item.type,
        frontAsset: sides.front,
        backAsset: sides.back,
        number: item.asksNumber ? (numbers[item.type] ?? null) : null,
      });
      setPickedSides((current) => ({ ...current, [item.type]: undefined }));
      setOpenType(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The upload did not go through. Try again.');
    }
  }

  async function viewUpload(type: DocumentType, side: 'front' | 'back' = 'front') {
    if (!user?.uid) return;
    setError(null);
    try {
      const url = await ownDocumentUrl(user.uid, type, side);
      // The web build can open the object directly; a phone hands the URL to
      // whatever can render it. Either way it is the driver's own file.
      const { Linking, Platform } = await import('react-native');
      if (Platform.OS === 'web') {
        window.open(url, '_blank', 'noopener');
      } else {
        await Linking.openURL(url);
      }
    } catch {
      setError('That upload could not be opened. Re-upload the photo if it is unreadable.');
    }
  }

  if (documents.isPending) {
    return (
      <Screen>
        <StateView kind="loading" message="Opening your checklist…" />
      </Screen>
    );
  }

  if (documents.isError) {
    return (
      <Screen>
        <StateView
          kind="error"
          title="Could not read your documents"
          message="Sign out and in again, then retry. Nothing was lost."
        />
      </Screen>
    );
  }

  return (
    <Screen>
      <View style={{ gap: theme.spacing.lg }}>
        <ScreenHeader
          title="Document checklist"
          subtitle="Upload each document so our team can verify your account. You stay offline for trips until it is approved."
        />

        <Card tone="flat" style={{ gap: theme.spacing.xs }}>
          <Text variant="bodyStrong" tone="default">Before you submit</Text>
          <Text variant="caption" tone="muted">
          Upload your profile photo, Aadhaar, driving licence and PAN card. Upload front and reverse photos for each card, then pay the one-time fee shown above. After payment is confirmed, tap Submit now to send your application to Admin. Bookings start only after approval.
          </Text>
        </Card>

        {error ? (
          <Card tone="flat" style={{ gap: theme.spacing.xs }}>
            <Text variant="bodyStrong" tone="danger">
              {error}
            </Text>
          </Card>
        ) : null}

        <DuesCard documentsReady={documentsReady} missingDocuments={missingDocuments} profile={profile} />

        {CHECKLIST.map((item) => {
          const row = rows.get(item.type);
          const status = row?.status ?? 'not_uploaded';
          const pill = STATUS_COPY[status];
          const isOpen = openType === item.type;
          const selected = pickedSides[item.type];
          const approved = status === 'approved';

          return (
            <Card key={item.type} tone="flat" style={{ gap: theme.spacing.sm }}>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: theme.spacing.md,
                }}
              >
                <Text variant="bodyStrong" tone="default">
                  {item.label}
                </Text>
                <StatusPill label={pill.label} tone={pill.tone} />
              </View>
              <Text variant="caption" tone="muted">
                {item.note}
              </Text>

              {status === 'rejected' && row?.rejectionNote ? (
                <Text variant="caption" tone="danger">
                  The office sent this back: {row.rejectionNote}
                </Text>
              ) : null}

              {approved ? (
                <View style={{ gap: theme.spacing.sm }}>
                  <Text variant="caption" tone="muted">Approved — contact the office if this document needs replacing.</Text>
                  <View style={{ flexDirection: 'row', gap: theme.spacing.sm, flexWrap: 'wrap' }}>
                    <Button
                      label={item.twoSided ? 'View front' : 'View photo'}
                      appearance="secondary"
                      size="sm"
                      onPress={() => void viewUpload(item.type, 'front')}
                      iconLeft={<Ionicons name="checkmark-circle-outline" size={16} color={theme.colors.textBrand} />}
                    />
                    {item.twoSided && row?.hasBackFile ? (
                      <Button label="View back" appearance="secondary" size="sm" onPress={() => void viewUpload(item.type, 'back')} />
                    ) : null}
                  </View>
                </View>
              ) : (
                <>
                  {isOpen && item.asksNumber ? (
                    <Field
                      label="Document number"
                      value={numbers[item.type] ?? ''}
                      onChangeText={(value) => setNumbers((current) => ({ ...current, [item.type]: value }))}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      helper="Stored as its last four characters only."
                    />
                  ) : null}

                  {item.twoSided && row?.hasFrontFile ? (
                    <View style={{ flexDirection: 'row', gap: theme.spacing.sm, flexWrap: 'wrap' }}>
                      <Button label="View front" appearance="secondary" size="sm" onPress={() => void viewUpload(item.type, 'front')} />
                      {row.hasBackFile ? <Button label="View back" appearance="secondary" size="sm" onPress={() => void viewUpload(item.type, 'back')} /> : null}
                    </View>
                  ) : null}
                  {!item.twoSided && row?.hasFrontFile ? (
                    <Button label="View photo" appearance="secondary" size="sm" onPress={() => void viewUpload(item.type)} />
                  ) : null}
                  <View style={{ flexDirection: 'row', gap: theme.spacing.sm, flexWrap: 'wrap' }}>
                    <Button
                      label={isOpen ? 'Cancel' : status === 'rejected' ? 'Upload again' : 'Upload'}
                      appearance={isOpen ? 'secondary' : 'primary'}
                      size="sm"
                      onPress={() => setOpenType(isOpen ? null : item.type)}
                    />
                  </View>
                  {isOpen && item.twoSided ? (
                    <View style={{ gap: theme.spacing.sm }}>
                      {(['front', 'back'] as const).map((side) => {
                        const selection = selected?.[side];
                        const saved = side === 'front' ? row?.hasFrontFile : row?.hasBackFile;
                        return (
                          <View key={side} style={{ gap: theme.spacing.xs }}>
                            <Text variant="caption" tone="default">
                              {side === 'front' ? 'Front side' : 'Back / reverse side'} · {selection ? 'photo selected' : saved ? 'photo saved' : 'required'}
                            </Text>
                            {selection ? <Image source={{ uri: selection.uri }} style={{ width: 104, height: 72, borderRadius: 8 }} resizeMode="cover" /> : null}
                            <View style={{ flexDirection: 'row', gap: theme.spacing.sm, flexWrap: 'wrap' }}>
                              <Button label={`${side === 'front' ? 'Front' : 'Back'} · gallery`} size="sm" loading={upload.isPending} onPress={() => void pick(item, side, 'library')} />
                              <Button label={`${side === 'front' ? 'Front' : 'Back'} · camera`} appearance="secondary" size="sm" loading={upload.isPending} onPress={() => void pick(item, side, 'camera')} />
                            </View>
                          </View>
                        );
                      })}
                      <Button
                        label={upload.isPending ? 'Uploading both photos…' : 'Upload both photos'}
                        onPress={() => void uploadBothSides(item)}
                        loading={upload.isPending}
                        disabled={!selected?.front || !selected?.back}
                      />
                    </View>
                  ) : null}
                  {isOpen && !item.twoSided ? (
                    <View style={{ flexDirection: 'row', gap: theme.spacing.sm, flexWrap: 'wrap' }}>
                      <Button label="From gallery" size="sm" loading={upload.isPending} onPress={() => void pick(item, 'front', 'library')} />
                      <Button label="Take a photo" appearance="secondary" size="sm" loading={upload.isPending} onPress={() => void pick(item, 'front', 'camera')} />
                    </View>
                  ) : null}
                </>
              )}
            </Card>
          );
        })}
      </View>
    </Screen>
  );
}
