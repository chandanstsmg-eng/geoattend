import type { Metadata } from 'next';
import Link from 'next/link';
import { ContactLine, LegalPage } from '@/components/legal-page';

// Terms and conditions for companies using TimeSync. Describes the product as it is (editions, 30-day trial,
// Razorpay billing, payroll calculates but does not file returns, the face check is a prompt and never proof).
// Have it reviewed by a lawyer before relying on it (in particular sections 9 and 12).

export const metadata: Metadata = {
  title: 'Terms and conditions — TimeSync',
  description: 'The terms for companies that use TimeSync for attendance, workforce management and payroll.',
  alternates: { canonical: '/terms' },
};

export default function Terms() {
  return (
    <LegalPage title="Terms and conditions" updated="30 November 2026">
      <p>
        These terms apply between Dhisha AI (&ldquo;we&rdquo;) and the company or business that creates a TimeSync account (&ldquo;you&rdquo;). By creating an
        account or using TimeSync you agree to them. The person who accepts them for a company confirms that they are allowed to do so.
      </p>

      <h2>1. The service</h2>
      <p>
        TimeSync provides GPS-verified attendance through an Android staff app, a web dashboard for owners, managers, supervisors and accountants, and, in the
        editions that include them, overtime, tasks, reports and payroll. What each edition includes is described on our <Link href="/#editions">home page</Link>{' '}
        and in the dashboard.
      </p>

      <h2>2. Your account</h2>
      <ul>
        <li>Give accurate details and keep them up to date.</li>
        <li>Keep passwords and sign-in codes private. You are responsible for what happens under your company&rsquo;s accounts.</li>
        <li>Tell us straight away if you think an account has been misused.</li>
      </ul>

      <h2>3. Trial, editions and payment</h2>
      <ul>
        <li>A new company can try TimeSync free for 30 days. No payment is taken for the trial.</li>
        <li>After the trial, continued use of a paid edition is billed in advance for the period you choose, at the price shown in the dashboard before you pay.</li>
        <li>Payments are taken through Razorpay or by bank transfer. Invoices are available in the dashboard.</li>
        <li>
          If a payment is overdue and the grace period has ended, the account becomes read-only: you can still view and export your records, and changes are
          possible again once it is paid. Your records are not deleted because a payment is late.
        </li>
        <li>Fees already paid are not refunded for a period that has started, unless the law requires it or we agree otherwise in writing.</li>
      </ul>

      <h2>4. Your staff and their data</h2>
      <p>You decide whose data is entered into TimeSync and why, so you are responsible for doing so lawfully. In particular you agree to:</p>
      <ul>
        <li>tell your staff, before they use the app, that their location is recorded during shifts and, if you turn them on, that shift photos and the face check are used;</li>
        <li>use location, photos and the face check only to manage attendance and work, never to follow anyone outside working hours;</li>
        <li>answer your staff&rsquo;s requests to see, correct or delete their data, with our help where needed.</li>
      </ul>
      <p>
        We process your staff&rsquo;s data only on your behalf and as described in our <Link href="/privacy">privacy policy</Link>.
      </p>

      <h2>5. Your data stays yours</h2>
      <p>
        You own the records you put into TimeSync. You can export them as PDF, Excel or CSV reports while your account is active. We do not sell your data or use it
        for anything other than providing and improving the service for you.
      </p>

      <h2>6. Acceptable use</h2>
      <p>You must not:</p>
      <ul>
        <li>use TimeSync to track anyone without their knowledge, or for any unlawful purpose;</li>
        <li>try to fake locations, check-ins or photos, or help anyone do so;</li>
        <li>try to get into another company&rsquo;s data, test or overload the service without our written permission, or copy or resell it.</li>
      </ul>

      <h2>7. Payroll and reports</h2>
      <p>
        TimeSync calculates pay, PF, ESI, Professional Tax and TDS from the settings and records you enter, and shows how each deduction was worked out. You remain
        responsible for checking pay before you approve it, for paying your staff and for filing statutory returns. TimeSync does not file returns and is not tax or
        legal advice.
      </p>

      <h2>8. Attendance evidence</h2>
      <p>
        Location and photos are evidence for a person to review, not automatic proof. GPS accuracy depends on the phone and its surroundings, and a face check can
        fail because of light, glasses or a new beard. That is why uncertain records are held for a manager to decide. Base decisions about people on that review.
      </p>

      <h2>9. Availability and changes</h2>
      <p>
        We work to keep TimeSync available and secure, but we do not promise that it will always be uninterrupted or error-free. We may improve or change features;
        if a change removes something important from your edition, we will tell you in advance.
      </p>

      <h2>10. Ending your account</h2>
      <ul>
        <li>You can stop using TimeSync at any time. Export what you need first.</li>
        <li>We may suspend or close an account that breaks these terms, after a warning unless the breach is serious or the law requires us to act at once.</li>
        <li>After an account is closed, records are deleted or kept according to the retention rules in our privacy policy and the law.</li>
      </ul>

      <h2>11. Liability</h2>
      <p>
        To the extent the law allows, we are not liable for indirect or consequential loss, such as lost profit or data you did not export, and our total liability
        for any claim is limited to the fees you paid us in the twelve months before it. Nothing in these terms limits liability that cannot be limited by law.
      </p>

      <h2>12. Law and disputes</h2>
      <p>These terms are governed by the laws of India. We will first try to settle any dispute by talking to you; if that fails, the courts of India will decide it.</p>

      <h2>13. Changes to these terms</h2>
      <p>If we change these terms we will update this page and the date at the top, and tell company owners about important changes before they take effect.</p>

      <h2>Contact</h2>
      <p>
        Questions about these terms: <ContactLine />.
      </p>
    </LegalPage>
  );
}
