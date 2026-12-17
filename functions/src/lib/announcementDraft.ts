/** A local, clearly labelled draft for when the AI provider is unavailable. */
export function localAnnouncementDraft(brief: string, audience: 'all' | 'customers' | 'drivers') {
  const input = brief.trim().replace(/\s+/g, ' ');
  const hindi = /[\u0900-\u097f]/.test(input);
  const offer = /\b(coupon|discount|offer|promo|promotion)\b|कूपन|ऑफर|छूट/i.test(input);
  const trip = /\b(booking|trip|ride|pickup)\b|बुकिंग|यात्रा/i.test(input);
  const earnings = /\b(earning|earnings|payout|settlement|commission)\b|कमाई|भुगतान/i.test(input);
  const title = hindi
    ? offer ? 'DrivX ऑफर' : trip ? 'DrivX ट्रिप अपडेट' : earnings ? 'DrivX भुगतान अपडेट' : 'DrivX अपडेट'
    : offer ? 'DrivX offer' : trip ? 'DrivX trip update' : earnings ? 'DrivX earnings update' :
      audience === 'drivers' ? 'DrivX Captain update' : 'DrivX update';
  const message = input
    .replace(/^remind (?:customers|drivers|captains|users)(?: that)? they can\s+/i, 'You can ')
    .replace(/^(?:announce|notify (?:customers|drivers|captains|users)(?: that)?)[ :]+/i, '');
  const bounded = message.length <= 499 ? message : `${message.slice(0, 496).replace(/\s+\S*$/, '')}…`;
  const body = /[.!?।…]$/.test(bounded) ? bounded : `${bounded}.`;
  return { title, body, source: 'template' as const };
}
