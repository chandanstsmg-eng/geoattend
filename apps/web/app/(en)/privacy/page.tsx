import type { Metadata } from 'next';
import Link from 'next/link';
import { ContactLine, LegalPage } from '@/components/legal-page';

// Privacy policy. Every statement here describes what the product does today (apps/api: retention.ts,
// settings.service.ts, faces.ts, lib/auth.ts, payments/razorpay.ts, lib/sms). If the product changes, change this page.
// Have it reviewed by a lawyer before relying on it.

export const metadata: Metadata = {
  title: 'Privacy policy — TimeSync',
  description: 'What TimeSync collects, why, how long it is kept, who processes it and the rights of companies and their staff.',
  alternates: { canonical: '/privacy' },
};

export default function Privacy() {
  return (
    <LegalPage title="Privacy policy" updated="30 November 2026">
      <p>
        TimeSync is an attendance, workforce and payroll service made by Dhisha AI in India. This policy explains what we collect on this website and in the
        TimeSync service, why, how long it is kept and what choices you have. It is written with India&rsquo;s Digital Personal Data Protection Act, 2023 in mind.
      </p>

      <h2>Who is responsible</h2>
      <p>
        <strong>This website:</strong> Dhisha AI decides what is collected here and is responsible for it.
      </p>
      <p>
        <strong>The TimeSync service:</strong> a company (an employer) creates an account and adds its staff. The company decides why and how its staff&rsquo;s data is
        used, so it is responsible for that data (the &ldquo;data fiduciary&rdquo;). Dhisha AI processes the data on the company&rsquo;s behalf and only to run the
        service. If you work for a company that uses TimeSync, please contact your employer first about your data; we will help them answer you.
      </p>

      <h2>What this website collects</h2>
      <ul>
        <li>
          <strong>No forms, no sign-up and no advertising.</strong> Creating an account happens in the TimeSync dashboard, covered below.
        </li>
        <li>
          <strong>Request logs.</strong> Like every website, our hosting provider records technical details of each request (IP address, browser, page, time) to
          run and protect the site.
        </li>
        <li>
          <strong>Visit counting, only if you allow it.</strong> See <a href="#cookies">Cookies and analytics</a>.
        </li>
      </ul>

      <h2>What the TimeSync service collects</h2>
      <ul>
        <li>
          <strong>Account details:</strong> company name, and the name, e-mail address, phone number and password (stored only as a secure hash) of the people who
          use the dashboard.
        </li>
        <li>
          <strong>Staff details the company enters:</strong> such as name, employee code, phone number, role, workplace, shifts and, if the company uses payroll,
          pay and statutory deduction details (PF, ESI, Professional Tax, TDS).
        </li>
        <li>
          <strong>Location, only during a shift.</strong> The staff app uses the phone&rsquo;s location to confirm a check-in at the workplace and, while a shift is
          running, to record where the person is relative to the workplace. Tracking stops when the shift ends, and the phone shows a notice while it is on.
        </li>
        <li>
          <strong>Photos and the face check.</strong> If the company turns it on, staff take a photo at the start and end of a shift. For the face check, a person
          enrols five guided photos once; we compute a numerical description of the face from them on our own servers and compare each shift photo with it. A
          failed match is never treated as proof: it holds the record for a manager to look at.
        </li>
        <li>
          <strong>Work records:</strong> attendance, breaks, leave, overtime, tasks, approvals, advances and loans, payslips, and the device and app permission status
          needed to show whether tracking is working.
        </li>
        <li>
          <strong>Audit log:</strong> when an administrator views someone&rsquo;s location or photo, or changes a record, it is logged.
        </li>
      </ul>

      <h2>Why we use it</h2>
      <p>
        Only to provide the service the company signed up for: verifying attendance, showing the workforce, running approvals and reports, calculating payroll,
        sending sign-in codes and service e-mails, billing the subscription, keeping accounts secure and meeting legal obligations. We do not sell personal data, use
        it for advertising or build profiles of anyone for other purposes.
      </p>

      <h2>How long it is kept</h2>
      <ul>
        <li>
          <strong>Location history:</strong> 90 days by default. The company can set a period from 1 day to 10 years; older location data is deleted automatically.
        </li>
        <li>
          <strong>Shift photos:</strong> each photo has a retention date set by the company (180 days by default). The company owner can delete a photo earlier, with
          a recorded reason. Face check enrolment photos and their face description are kept until an administrator resets the enrolment.
        </li>
        <li>
          <strong>Attendance and payroll records</strong> are kept because employers must keep them by law. A request to delete an account is recorded and decided by
          the company owner; records with a legal retention period are kept until it ends.
        </li>
        <li>
          <strong>E-mail attachments</strong> (such as invoices) are removed from our e-mail queue 30 days after sending.
        </li>
      </ul>

      <h2>Who processes it for us</h2>
      <p>We use a small number of service providers, each only for its part of the service:</p>
      <ul>
        <li>cloud hosting and database providers, to run the website, dashboard and service;</li>
        <li>an e-mail delivery provider, for sign-in codes, invitations and service e-mails;</li>
        <li>an SMS provider (MSG91 or Twilio), if a company uses text-message codes;</li>
        <li>Razorpay, to take subscription payments. Card and bank details go to Razorpay directly; we never see or store them.</li>
      </ul>
      <p>We share data with authorities only when the law requires it.</p>

      <h2>How it is protected</h2>
      <ul>
        <li>All connections use HTTPS.</li>
        <li>Each company&rsquo;s records are kept apart by the database itself, not only by the application.</li>
        <li>Photos are stored privately and opened only through short-lived signed links, and every view is logged.</li>
        <li>Sign-in is protected by rate limits and one-time codes, and passwords are stored only as hashes.</li>
      </ul>

      <h2 id="cookies">Cookies and analytics</h2>
      <p>
        <strong>This website sets no cookies.</strong> If you allow it in the panel at the bottom of the page, we count visits with Vercel Web Analytics, which uses
        no cookies and collects no personal data: it records the page, the referring site, the country and the browser type, and counts visitors with an anonymous
        value that changes every day. If you say no, nothing is loaded. Your choice is kept in your browser, and you can change it any time with{' '}
        <strong>Cookie settings</strong> in the footer.
      </p>
      <p>
        <strong>The TimeSync dashboard</strong> uses only strictly necessary cookies: they keep you signed in and protect forms against cross-site requests. They
        are not used for tracking and cannot be switched off without signing out.
      </p>

      <h2>Your rights</h2>
      <p>
        You can ask to see the personal data held about you, to correct or complete it, to have it deleted where the law allows, and to nominate someone to act for
        you. Staff can see their own attendance and location history in the app. Write to <ContactLine />; staff of a company using TimeSync should start with their
        employer. If you are not satisfied with the answer, you can complain to the Data Protection Board of India.
      </p>

      <h2>Children</h2>
      <p>TimeSync is a service for businesses and their working staff. It is not meant for children, and we do not knowingly collect data about anyone under 18.</p>

      <h2>Changes</h2>
      <p>
        If we change this policy we will update this page and the date at the top. Important changes are also announced to company owners in the dashboard or by
        e-mail.
      </p>

      <h2>Contact</h2>
      <p>
        Questions or complaints about privacy: <ContactLine />. See also our <Link href="/terms">terms and conditions</Link>.
      </p>
    </LegalPage>
  );
}
