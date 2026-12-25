import { describe, expect, it } from 'vitest';
import { announcementWhatsAppStatus, resolveAnnouncementChannels } from '../src/lib/announcementDelivery';

describe('announcement channel fallback', () => {
  it('always queues the app inbox when WhatsApp is selected', () => {
    expect(resolveAnnouncementChannels(false, true)).toEqual({ sendApp: true, sendWhatsApp: true });
  });

  it('keeps an app-only announcement independent from WhatsApp setup', () => {
    expect(resolveAnnouncementChannels(true, false)).toEqual({ sendApp: true, sendWhatsApp: false });
    expect(announcementWhatsAppStatus({ requested: false, templateName: '', phoneNumberId: '', accessToken: '' })).toBe('not_requested');
  });

  it('marks WhatsApp pending when Meta template approval/configuration is missing', () => {
    expect(announcementWhatsAppStatus({ requested: true, templateName: 'NOT_CONFIGURED', phoneNumberId: '123', accessToken: 'token' }))
      .toBe('awaiting_approved_template');
    expect(announcementWhatsAppStatus({ requested: true, templateName: 'drivx_marketing', phoneNumberId: '', accessToken: 'token' }))
      .toBe('not_configured');
    expect(announcementWhatsAppStatus({ requested: true, templateName: 'drivx_marketing', phoneNumberId: '123', accessToken: 'token' }))
      .toBe('ready');
  });
});
