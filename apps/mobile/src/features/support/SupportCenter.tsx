import { useEffect, useRef, useState } from 'react';
import { Animated, Linking, Pressable, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  Button,
  Card,
  Field,
  Screen,
  ScreenHeader,
  Text,
  useReducedMotion,
  useTheme,
} from '@drivx/ui';
import { CUSTOMER_CARE_CONTACTS } from '@drivx/domain';
import { useMyTickets, useTicketMessages } from '../customer/queries';
import { useAskSupport, useReplyTicket, type SupportChatTurn } from '../customer/mutations';
import { dateTime } from '../customer/labels';
import { useSession } from '../auth/AuthProvider';
import type { LegalRole } from '../legal/documents';

const ACTIVE_STATUSES = new Set(['open', 'in_progress', 'awaiting_customer']);

function greeting(language: 'en' | 'hi'): string {
  return language === 'hi'
    ? 'नमस्ते! मैं DrivX bookings, किराये, GST, trips, drivers और app के बारे में मदद कर सकता हूँ। हिंदी या English चुनें। जरूरत हो तो HUMAN लिखकर इसी chat में support team से जुड़ें।'
    : 'Hi! I can help with DrivX bookings, fares, GST, trips, drivers and the app. Ask in English, or switch to हिंदी. Type HUMAN to bring DrivX support into this same chat.';
}

export function SupportCenter({ role }: { role: LegalRole }) {
  const theme = useTheme();
  const focused = useIsFocused();
  const reducedMotion = useReducedMotion();
  const { user } = useSession();
  const ticketRole = role === 'driver' ? 'driver' : 'customer';
  const tickets = useMyTickets(ticketRole);
  const assistant = useAskSupport(ticketRole);
  const reply = useReplyTicket(ticketRole);
  const [language, setLanguage] = useState<'en' | 'hi'>('en');
  const [chat, setChat] = useState<SupportChatTurn[]>([{ role: 'assistant', content: greeting('en') }]);
  const [chatDraft, setChatDraft] = useState('');
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [showPastTickets, setShowPastTickets] = useState(false);
  const [whatsappPulse] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!focused || reducedMotion) {
      whatsappPulse.setValue(0);
      return undefined;
    }
    const pulse = Animated.loop(Animated.sequence([
      Animated.timing(whatsappPulse, { toValue: 1, duration: 1350, useNativeDriver: true }),
      Animated.timing(whatsappPulse, { toValue: 0, duration: 1350, useNativeDriver: true }),
    ]));
    pulse.start();
    return () => pulse.stop();
  }, [whatsappPulse, focused, reducedMotion]);

  const activeTicket = (tickets.data ?? []).find((ticket) => ACTIVE_STATUSES.has(ticket.status)) ?? null;
  const selectedTicket = selectedTicketId
    ? (tickets.data ?? []).find((ticket) => ticket.id === selectedTicketId && ACTIVE_STATUSES.has(ticket.status))
    : null;
  const conversationTicket = selectedTicket ?? activeTicket;
  const ticketMessages = useTicketMessages(conversationTicket?.id ?? null, ticketRole);
  const lastActiveTicketId = useRef<string | null>(null);

  useEffect(() => {
    if (conversationTicket) {
      lastActiveTicketId.current = conversationTicket.id;
      return;
    }
    const previousId = lastActiveTicketId.current;
    const previousTicket = previousId ? (tickets.data ?? []).find((ticket) => ticket.id === previousId) : null;
    if (previousTicket && !ACTIVE_STATUSES.has(previousTicket.status)) {
      // A resolved chat ends here. The next message starts a clean AI conversation.
      setSelectedTicketId(null);
      setChat([{ role: 'assistant', content: greeting(language) }]);
      setChatDraft('');
      setFeedback(null);
    }
    lastActiveTicketId.current = null;
  }, [conversationTicket, tickets.data, language]);

  const supportWhatsAppNumber = CUSTOMER_CARE_CONTACTS.phones[0]?.e164.replace(/\D/g, '') ?? '';
  const supportWhatsAppText = `${ticketRole.toUpperCase()}: Hi DrivX, I need support.`;

  function askAssistant() {
    const message = chatDraft.trim();
    if (message.length < 2 || assistant.isPending) return;
    const history = chat.slice(1).slice(-8);
    setChat((rows) => [...rows, { role: 'user' as const, content: message }].slice(-10));
    setChatDraft('');
    setFeedback(null);
    assistant.mutate({ message, language, history }, {
      onSuccess: (result) => {
        setChat((rows) => [...rows, { role: 'assistant' as const, content: result.reply }].slice(-10));
        if (result.ticketId) setSelectedTicketId(result.ticketId);
      },
      onError: (error) => setFeedback(error instanceof Error ? error.message : 'Could not reach the DrivX assistant. Please try again.'),
    });
  }

  function sendMessage() {
    const message = chatDraft.trim();
    if (message.length < 2) return;
    if (!conversationTicket) {
      askAssistant();
      return;
    }
    setFeedback(null);
    reply.mutate({ id: conversationTicket.id, body: message }, {
      onSuccess: () => setChatDraft(''),
      onError: (error) => setFeedback(error instanceof Error ? error.message : 'Could not send your reply.'),
    });
  }

  const conversationTurns = [...chat];
  for (const message of ticketMessages.data ?? []) {
    const turnRole = message.authorUid === user?.uid ? 'user' : 'assistant';
    const alreadyShown = conversationTurns.some((turn) => turn.role === turnRole && turn.content === message.body);
    if (!alreadyShown) conversationTurns.push({ role: turnRole, content: message.body });
  }

  const pastTickets = (tickets.data ?? []).filter((ticket) => !ACTIVE_STATUSES.has(ticket.status)).slice(0, 5);
  const busy = assistant.isPending || reply.isPending;

  return (
    <Screen>
      <View style={{ width: '100%', maxWidth: 680, alignSelf: 'center', gap: theme.spacing.lg }}>
        <ScreenHeader title="Support" subtitle="Ask DrivX AI first. If a person needs to help, they’ll reply in this same chat." />

        <Card style={{ width: '100%', gap: theme.spacing.sm }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing.sm }}>
            <View style={{ flex: 1, minWidth: 150, gap: theme.spacing.xxs }}>
              <Text variant="overline" tone="muted">DRIVX SUPPORT · {ticketRole.toUpperCase()}</Text>
              <Text variant="heading" tone="brand">{conversationTicket ? 'DrivX support chat' : 'Ask DrivX assistant'}</Text>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.xs }}>
              <Button label="EN" size="sm" appearance="secondary" selected={language === 'en'} onPress={() => setLanguage('en')} accessibilityLabel="Reply in English" />
              <Button label="हिंदी" size="sm" appearance="secondary" selected={language === 'hi'} onPress={() => setLanguage('hi')} accessibilityLabel="जवाब हिंदी में दें" />
            </View>
          </View>

          {conversationTicket ? (
            <View style={{ borderRadius: theme.radius.md, backgroundColor: theme.colors.successSoft, padding: theme.spacing.sm, gap: 3 }}>
              <Text variant="bodyStrong" style={{ color: theme.statusInk.success }}>Connected to DrivX support</Text>
              <Text variant="caption" style={{ color: theme.statusInk.success }}>Ticket {conversationTicket.id} · {conversationTicket.status.replace(/_/g, ' ')}</Text>
            </View>
          ) : (
            <Text variant="caption" tone="muted">Your signed-in {ticketRole} account controls which trip records the assistant can see. Type HUMAN any time to ask for a person.</Text>
          )}

          <View accessibilityLabel="DrivX support conversation" style={{ gap: theme.spacing.xs, paddingVertical: theme.spacing.xs }}>
            {conversationTurns.slice(-30).map((turn, index) => (
              <View key={`${index}-${turn.role}-${turn.content.slice(0, 16)}`} style={{ alignSelf: turn.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: '94%', minWidth: 0, borderRadius: theme.radius.md, backgroundColor: turn.role === 'user' ? theme.colors.primarySoft : theme.colors.surfaceMuted, padding: theme.spacing.sm }}>
                <Text variant="caption" style={turn.role === 'user' ? { color: theme.colors.primaryInk } : undefined}>{turn.content}</Text>
              </View>
            ))}
            {assistant.isPending ? <Text variant="caption" tone="muted">DrivX is replying…</Text> : null}
            {ticketMessages.isPending && conversationTicket ? <Text variant="caption" tone="muted">Loading support replies…</Text> : null}
            {ticketMessages.isError && conversationTicket ? <Text variant="caption" tone="danger">Could not load support replies right now.</Text> : null}
            {tickets.isError ? <Text variant="caption" tone="danger">Could not load your support ticket. Please try again shortly.</Text> : null}
          </View>

          <Field
            label={conversationTicket ? 'Reply to DrivX support' : 'Ask about your trip, fare, GST or DrivX'}
            value={chatDraft}
            onChangeText={setChatDraft}
            multiline
            helper="2 characters minimum. Never include an OTP, password or card details."
          />
          <Button
            label={busy ? 'Sending…' : conversationTicket ? 'Send reply to DrivX support' : 'Send to DrivX assistant'}
            onPress={sendMessage}
            loading={busy}
            fullWidth
            size="lg"
            appearance="primary"
            keepBrandWhenDisabled
            iconLeft={<Ionicons name="sparkles-outline" size={18} color={theme.colors.onPrimary} />}
            style={{ minHeight: 68, borderRadius: theme.radius.lg }}
            disabled={chatDraft.trim().length < 2 || busy}
          />

          {supportWhatsAppNumber ? (
            <Animated.View style={{ transform: [{ scale: whatsappPulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.012] }) }] }}>
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={`Continue with DrivX support on WhatsApp as a ${ticketRole}`}
                onPress={() => void Linking.openURL(`https://wa.me/${supportWhatsAppNumber}?text=${encodeURIComponent(supportWhatsAppText)}`).catch(() => setFeedback('Could not open WhatsApp. Please try again from your phone.'))}
                style={{ minHeight: 72, overflow: 'hidden', flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, paddingHorizontal: theme.spacing.md, paddingVertical: theme.spacing.sm, borderRadius: 18, backgroundColor: '#1769E8', shadowColor: '#0D55D6', shadowOffset: { width: 0, height: 7 }, shadowOpacity: 0.24, shadowRadius: 13, elevation: 5 }}
              >
                <View pointerEvents="none" style={{ position: 'absolute', width: 100, height: 100, right: -26, top: -35, borderRadius: 50, backgroundColor: 'rgba(255,255,255,0.10)' }} />
                <View style={{ width: 44, height: 44, flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderRadius: 15, backgroundColor: 'rgba(255,255,255,0.17)' }}>
                  <Ionicons name="logo-whatsapp" size={25} color="#FFFFFF" />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <Text variant="bodyStrong" style={{ color: '#FFFFFF' }}>Continue on WhatsApp</Text>
                  <Text variant="caption" style={{ color: '#E7F0FF' }}>DrivX support · {CUSTOMER_CARE_CONTACTS.phones[0]?.label}</Text>
                </View>
                <View style={{ width: 34, height: 34, flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderRadius: 17, backgroundColor: 'rgba(255,255,255,0.16)' }}>
                  <Ionicons name="arrow-forward" size={18} color="#FFFFFF" />
                </View>
              </Pressable>
            </Animated.View>
          ) : null}

          <View style={{ gap: theme.spacing.xs, borderTopWidth: theme.borderWidth.hairline, borderTopColor: theme.colors.border, paddingTop: theme.spacing.sm }}>
            <Text variant="label" tone="muted">Call or email DrivX support</Text>
            {CUSTOMER_CARE_CONTACTS.phones.map((contact) => (
              <Pressable
                key={contact.e164}
                accessibilityRole="link"
                accessibilityLabel={`Call DrivX support at ${contact.label}`}
                onPress={() => void Linking.openURL(`tel:${contact.e164}`).catch(() => setFeedback('Could not open the phone app.'))}
                style={{ minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, paddingHorizontal: theme.spacing.sm, borderRadius: theme.radius.sm, backgroundColor: theme.colors.surfaceMuted }}
              >
                <Ionicons name="call-outline" size={18} color={theme.colors.primaryInk} />
                <Text variant="body" style={{ flex: 1, minWidth: 0 }}>{contact.label}</Text>
                <Text variant="caption" tone="primary">Call</Text>
              </Pressable>
            ))}
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={`Email DrivX support at ${CUSTOMER_CARE_CONTACTS.email}`}
              onPress={() => void Linking.openURL(`mailto:${CUSTOMER_CARE_CONTACTS.email}`).catch(() => setFeedback('Could not open your email app.'))}
              style={{ minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, paddingHorizontal: theme.spacing.sm, borderRadius: theme.radius.sm, backgroundColor: theme.colors.surfaceMuted }}
            >
              <Ionicons name="mail-outline" size={18} color={theme.colors.primaryInk} />
              <Text variant="body" style={{ flex: 1, minWidth: 0, flexShrink: 1 }}>{CUSTOMER_CARE_CONTACTS.email}</Text>
              <Ionicons name="open-outline" size={16} color={theme.colors.textMuted} />
            </Pressable>
          </View>

          {feedback ? <Text variant="caption" tone="danger" accessibilityRole="alert">{feedback}</Text> : null}
        </Card>

        {pastTickets.length ? (
          <Card tone="flat" style={{ width: '100%', gap: theme.spacing.xs }}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: showPastTickets }} onPress={() => setShowPastTickets((open) => !open)} style={{ minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing.sm }}>
              <Text variant="bodyStrong" tone="brand">Previous conversations · {pastTickets.length}</Text>
              <Text variant="bodyStrong" tone="brand">{showPastTickets ? '−' : '+'}</Text>
            </Pressable>
            {showPastTickets ? pastTickets.map((ticket) => (
              <View key={ticket.id} style={{ borderTopWidth: theme.borderWidth.hairline, borderTopColor: theme.colors.border, paddingTop: theme.spacing.xs, gap: 2 }}>
                <Text variant="caption">{ticket.subject} · {ticket.status.replace(/_/g, ' ')}</Text>
                <Text variant="caption" tone="faint">Ticket {ticket.id}{ticket.createdAtMs ? ` · ${dateTime(ticket.createdAtMs)}` : ''}</Text>
              </View>
            )) : null}
          </Card>
        ) : null}
      </View>
    </Screen>
  );
}
