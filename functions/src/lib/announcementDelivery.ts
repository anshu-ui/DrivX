export type AnnouncementWhatsAppStatus = 'not_requested' | 'awaiting_approved_template' | 'not_configured' | 'ready';

/** A WhatsApp announcement always gets the durable DrivX app inbox fallback too. */
export function resolveAnnouncementChannels(sendApp: boolean, sendWhatsApp: boolean): {
  sendApp: boolean;
  sendWhatsApp: boolean;
} {
  return { sendApp: sendApp || sendWhatsApp, sendWhatsApp };
}

export function announcementWhatsAppStatus(input: {
  requested: boolean;
  templateName: string;
  phoneNumberId: string;
  accessToken: string;
}): AnnouncementWhatsAppStatus {
  if (!input.requested) return 'not_requested';
  if (!input.templateName.trim() || input.templateName.trim().toUpperCase() === 'DISABLED' || input.templateName.trim().toUpperCase() === 'NOT_CONFIGURED') {
    return 'awaiting_approved_template';
  }
  if (!input.phoneNumberId.trim() || !input.accessToken.trim()) return 'not_configured';
  return 'ready';
}
