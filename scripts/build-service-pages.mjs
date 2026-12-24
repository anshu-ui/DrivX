// Generate the public service guides from the reviewed copy below.
import { mkdirSync, writeFileSync } from 'node:fs';

const guides = [
  {
    slug: 'driver-for-own-car',
    title: 'Book a Driver for Your Own Car in Delhi NCR',
    label: 'Local driver',
    description: 'Book a local one-way driver for your own car in Delhi NCR. Learn how DrivX pickup, route estimates and trip confirmation work.',
    intro: 'A local one-way booking is for a journey where you need a driver to take your own car from pickup to a destination.',
    sections: [
      ['When to choose a local driver', 'Use a one-way booking for an office commute, an appointment or an airport drop when you only need the driver for the trip to your destination. If you need the same driver to wait and bring you back, compare the round-trip options in the booking flow.'],
      ['How to book', 'Enter your pickup and destination, check the route and choose your pickup time. Review the fare estimate and any applicable charges before confirming. Once a driver is assigned, you can follow the booking status in the customer app.'],
      ['What to have ready', 'Your own roadworthy car and its valid documents are needed for the journey. Make sure the pickup pin is easy to find, and have the trip start code ready when the driver arrives.'],
    ],
    faq: [
      ['Does DrivX provide the car?', 'This service provides a driver for your own car. You supply the vehicle.'],
      ['Can I schedule a pickup?', 'Choose a scheduled pickup in the booking flow when available. Driver availability and the quote are shown in the app.'],
    ],
  },
  {
    slug: 'hourly-driver',
    title: 'Hourly Driver Booking for Your Car in Delhi NCR',
    label: 'Hourly driver',
    description: 'Explore DrivX hourly driver booking for your own car in Delhi NCR, including time packages, round trips and fare estimates.',
    intro: 'An hourly driver booking can suit a day of errands, appointments or a return journey where you need the driver for a selected period.',
    sections: [
      ['When an hourly package helps', 'Choose an hourly option when the time with the driver matters to your plans. If you want a driver to return with you after an appointment, select the round-trip option and review the package details in the app.'],
      ['Understand the package', 'The booking screen shows the available duration and included distance for the selected package. Review the estimated fare and the rules for extra distance, overtime, waiting and any applicable night charge before confirming.'],
      ['Plan your pickup', 'Enter the pickup location and scheduled time. Check the destination and return plan carefully so the driver has the right trip details. Your final fare can change if the verified trip exceeds the selected package.'],
    ],
    faq: [
      ['What if I need more time?', 'Overtime may apply after the package duration. Check the rate and conditions in your quote and final receipt.'],
      ['Can I use my own car?', 'Yes. The hourly chauffeur service is for the customer’s vehicle.'],
    ],
  },
  {
    slug: 'daily-driver',
    title: 'Daily Driver Booking for Your Car in Delhi NCR',
    label: 'Daily driver',
    description: 'Learn how DrivX Daily Driver packages work for your own car in Delhi NCR, with included hours, distance and clear fare estimates.',
    intro: 'Daily Driver is designed for a longer duty in your own car, such as a day of meetings, errands or personal travel.',
    sections: [
      ['Choose a full-day package', 'In the customer booking flow, select Daily and review the packages available for your area. Each package shows its hours, included distance and price so you can choose one that fits your plans.'],
      ['Plan the duty', 'Set the pickup point and time, then check the details before confirming. Keep the vehicle ready and share relevant pickup instructions through the booking flow. Availability depends on eligible drivers in the service area.'],
      ['Review extra charges', 'The quote explains applicable distance, overtime, waiting and night charges. Review those terms before booking and check the final trip receipt for the completed duty breakdown.'],
    ],
    faq: [
      ['Is Daily Driver a car rental?', 'The service is for a driver to operate your own car during the selected duty.'],
      ['Where do I see package prices?', 'The available packages and applicable fare estimate are shown in the customer booking flow.'],
    ],
  },
  {
    slug: 'outstation-driver',
    title: 'Outstation Driver Booking for Your Own Car',
    label: 'Outstation driver',
    description: 'Explore DrivX outstation driver bookings for your own car. Compare one-way and round-trip options and review your fare before booking.',
    intro: 'An outstation booking is for an intercity journey in your own car with a driver. Review the available one-way and round-trip options for your route.',
    sections: [
      ['One-way or round trip', 'Choose one-way when the driver is needed to reach your destination. If you need the driver for a return journey, choose a round trip and review the duration and package details before confirming.'],
      ['Prepare for an intercity trip', 'Enter the correct pickup and destination and choose the planned departure time. Check the vehicle documents and any route requirements for your journey. The booking screen shows the current estimate and applicable fare rules.'],
      ['Follow the booking', 'After confirmation, use the Trips section to check assignment and status updates. If your plans change, review the available trip options or contact DrivX support through the app.'],
    ],
    faq: [
      ['How is an outstation round trip priced?', 'Round-trip packages can be based on days. Review the selected package and applicable extra charges in your quote.'],
      ['Can I see the driver details?', 'When a driver is assigned, the customer app shows the available driver and trip information.'],
    ],
  },
];

const escape = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const link = (guide) => `/services/${guide.slug}.html`;
const directory = 'public-site/services';
mkdirSync(directory, { recursive: true });
for (const guide of guides) {
  const url = 'https://drivx.in' + link(guide);
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'Service',
    name: guide.label,
    description: guide.description,
    url,
    provider: { '@id': 'https://drivx.in/#organization' },
    areaServed: { '@type': 'AdministrativeArea', name: 'Delhi NCR' },
  };
  const sections = guide.sections.map(([title, text]) =>
    `<section><h2>${escape(title)}</h2><p>${escape(text)}</p></section>`).join('\n');
  const faq = guide.faq.map(([question, answer]) =>
    `<details><summary>${escape(question)}</summary><p>${escape(answer)}</p></details>`).join('\n');
  const related = guides.filter((item) => item !== guide).map((item) =>
    `<a href="${link(item)}">${escape(item.label)}</a>`).join('\n');
  writeFileSync(`${directory}/${guide.slug}.html`, `<!doctype html>
<html lang="en-IN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(guide.title)} | DrivX</title>
  <meta name="description" content="${escape(guide.description)}">
  <meta name="robots" content="index, follow">
  <link rel="canonical" href="${url}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${escape(guide.title)}">
  <meta property="og:description" content="${escape(guide.description)}">
  <meta property="og:url" content="${url}">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/assets/drivx-services.css">
  <script type="application/ld+json">${JSON.stringify(schema).replaceAll('<', '\\u003c')}</script>
</head>
<body>
  <header><a href="/" aria-label="DrivX home"><img src="/assets/drivx-horizontal-lockup.png" alt="DrivX" width="130"></a><a href="/download-apps.html">Get the app</a></header>
  <main>
    <nav class="breadcrumb" aria-label="Breadcrumb"><a href="/">Home</a> / ${escape(guide.label)}</nav>
    <h1>${escape(guide.title)}</h1>
    <p class="intro">${escape(guide.intro)}</p>
    <a class="book" href="/customer/sign-in">Book a driver</a>
    ${sections}
    <section><h2>Common questions</h2>${faq}</section>
    <nav class="related" aria-label="Other driver services"><h2>Explore other services</h2>${related}</nav>
  </main>
  <footer><a href="/privacy-policy.html">Privacy policy</a><a href="/delete-account.html">Delete account</a><span>DrivX Mobility and Technology India Private Limited</span></footer>
</body>
</html>
`);
}
console.log(`Generated ${guides.length} public service guides.`);
