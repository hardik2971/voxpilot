import { Link } from 'react-router-dom';
import { AlertTriangle, FileText } from 'lucide-react';
import { PublicNav } from '../../components/layout/PublicLayout';
import { cn } from '../../lib/format';

type Kind = 'terms' | 'privacy' | 'aup' | 'deletion';
interface Doc {
  title: string;
  intro: string;
  sections: { id: string; h: string; p: string[] }[];
}

const DOCS: Record<Kind, Doc> = {
  terms: {
    title: 'Terms of Service',
    intro: 'These Terms govern access to and use of the VoxPilot platform, including AI voice agents, calling campaigns, knowledge bases, analytics, APIs and related services (the “Service”).',
    sections: [
      { id: 'accounts', h: '1. Accounts and workspaces', p: ['You must provide accurate registration information and keep credentials confidential. You are responsible for all activity in your workspace, including actions taken by invited team members and API keys you create.', 'Workspace owners control roles and access. You must promptly remove access for users who should no longer have it.'] },
      { id: 'use', h: '2. Use of the Service', p: ['You may use the Service only in compliance with these Terms, the Acceptable Use Policy and all laws applicable to you and to the people you contact, including telemarketing, consent, do-not-call, recording and data-protection laws.', 'You are solely responsible for obtaining and documenting any consent required before contacting a person, for honouring opt-outs, and for the content of prompts, scripts and knowledge you provide.'] },
      { id: 'ai', h: '3. AI-generated content', p: ['AI agents may produce inaccurate or incomplete responses. Summaries, sentiment and lead scores are AI-generated estimates and must not be the sole basis for decisions with legal or similarly significant effects.', 'You must configure appropriate disclosures, refusal and human-escalation behaviour for your use case.'] },
      { id: 'providers', h: '4. Third-party providers', p: ['The Service relies on third-party providers for telephony (e.g. Twilio, Plivo), voice synthesis (e.g. ElevenLabs), language models (e.g. OpenAI) and payments. Their availability and terms may affect the Service. Where you supply your own provider credentials, your agreement with that provider also applies.'] },
      { id: 'billing', h: '5. Plans, credits and payment', p: ['Paid plans renew automatically until cancelled. Credits are usage units consumed by billable call minutes and certain features; platform credits are separate from charges billed directly by third-party providers.', 'Payments are processed by hosted payment providers. Fees are non-refundable except where required by law or stated otherwise in writing. We may suspend outbound calling when credits are exhausted or payments are past due.'] },
      { id: 'data', h: '6. Customer data', p: ['You retain all rights to contacts, recordings, transcripts, knowledge sources and other data you submit (“Customer Data”). We process Customer Data to provide the Service as described in the Privacy Policy and any data processing agreement.', 'We do not use Customer Data to train foundation models without your explicit permission.'] },
      { id: 'suspension', h: '7. Suspension and termination', p: ['We may suspend or restrict the Service to prevent harm, investigate suspected misuse, comply with law or provider requirements, or address non-payment. You may close your workspace at any time; export your data before closure.'] },
      { id: 'warranty', h: '8. Disclaimers and liability', p: ['The Service is provided “as is”. To the maximum extent permitted by law, we disclaim implied warranties and our aggregate liability is limited to the fees you paid in the twelve months preceding the claim. Compliance tooling is a technical aid and does not constitute legal advice.'] },
      { id: 'changes', h: '9. Changes and contact', p: ['We may update these Terms with reasonable notice. Continued use after changes take effect constitutes acceptance. Questions: contact us through the Contact page.'] },
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    intro: 'This Policy explains how VoxPilot collects, uses and protects personal data when businesses (our customers) use the platform to place and receive AI-assisted calls, and when you visit our website.',
    sections: [
      { id: 'roles', h: '1. Controller and processor roles', p: ['For contact, call and knowledge data that customers upload or generate, the customer is the controller and VoxPilot acts as a processor acting on documented instructions. For account, billing and website data, VoxPilot is the controller.'] },
      { id: 'collect', h: '2. Data we process', p: ['Account data: names, emails, workspace details and authentication logs.', 'Contact data supplied by customers: names, phone numbers, email, company, tags, consent records and do-not-call status.', 'Call data: phone numbers, timestamps, durations, outcomes, and — where enabled and disclosed — call recordings, transcripts and AI-generated summaries, sentiment and lead scores.', 'Usage and device data: IP addresses, browser information and security logs.'] },
      { id: 'recordings', h: '3. Recordings and transcripts', p: ['Recording is configurable per workspace and campaign. When recording is disabled or required consent is not obtained, audio is not stored. Recordings are kept in private storage and are accessible only through short-lived, authenticated and audited links.', 'Provider transcription and AI-generated summaries are labelled distinctly so they are not confused with verbatim records.'] },
      { id: 'use', h: '4. How we use data', p: ['To provide, secure and support the Service; to bill for usage; to prevent abuse; and to comply with legal obligations. We do not sell personal data and do not use customer call content to train AI models without explicit authorization.'] },
      { id: 'subprocessors', h: '5. Subprocessors', p: ['We use carefully selected providers: telephony (Twilio, Plivo), voice synthesis (ElevenLabs), language and embedding models (OpenAI), payment processing (Stripe, PayPal, Razorpay), cloud hosting and email delivery. A current list is available on request.'] },
      { id: 'retention', h: '6. Retention', p: ['Customers set retention periods for recordings and transcripts within platform minimums. Expired items are deleted automatically unless placed on legal hold. Billing and audit records are retained as required by law.'] },
      { id: 'security', h: '7. Security', p: ['We use encryption in transit, encryption of provider credentials at rest, tenant isolation, role-based access control, rate limiting and audit logging. Staff access to customer content is time-bound, reason-coded and logged.'] },
      { id: 'rights', h: '8. Your rights', p: ['Depending on your location you may have rights to access, correct, export, delete or restrict processing of your data, and to object to processing. If your data was uploaded by one of our customers, contact that business first; we will assist them in responding.', 'Account holders can delete their own account at any time from Settings → Profile & security (web) or Profile & settings (mobile app); see Delete your account.'] },
      { id: 'transfers', h: '9. International transfers and contact', p: ['Data may be processed in countries other than your own with appropriate safeguards. Contact us via the Contact page for privacy enquiries.'] },
    ],
  },
  aup: {
    title: 'Acceptable Use Policy',
    intro: 'This Policy describes prohibited uses of VoxPilot. It exists to protect the people who receive calls, our customers and our telephony partners.',
    sections: [
      { id: 'consent', h: '1. Consent and opt-outs', p: ['Only call people for whom you have the consent required by applicable law for the call type and purpose (for example prior express written consent for certain automated marketing calls in the United States).', 'Honour opt-out requests immediately. Requests made during a call are added to your suppression list automatically and must not be removed without a lawful basis.'] },
      { id: 'dnc', h: '2. Do-not-call and calling hours', p: ['Scrub contact lists against applicable national and internal do-not-call registries before importing. Respect permitted local calling hours, holidays and frequency limits in the recipient’s timezone.'] },
      { id: 'disclosure', h: '3. AI and recording disclosure', p: ['Clearly disclose when a call is made by an automated or artificial voice where required, identify the business on whose behalf you are calling, and disclose call recording before it begins.'] },
      { id: 'regions', h: '4. Jurisdiction-specific obligations', p: ['You are responsible for obligations such as the TCPA, FCC/FTC rules and state laws in the United States; TRAI telecom commercial communications regulations, DLT registration and calling categories in India; and GDPR/ePrivacy and local rules in other regions. Obtain specialist advice before launching campaigns.'] },
      { id: 'prohibited', h: '5. Prohibited content and conduct', p: ['Harassment, threats, hate speech or deceptive impersonation of people, government agencies or other businesses.', 'Fraud, phishing, debt collection abuse, or collecting payment card numbers, passwords or government IDs by voice.', 'Political robocalls or emergency-line calling where prohibited; calls to healthcare or emergency numbers.', 'Spoofing caller ID or using numbers you are not authorized to use.'] },
      { id: 'security', h: '6. Platform integrity', p: ['Do not probe, overload or bypass security controls, rate limits, tenant isolation or usage metering, and do not share API keys publicly.'] },
      { id: 'enforcement', h: '7. Enforcement', p: ['We may pause campaigns, suspend workspaces, release numbers or report activity to providers and authorities when we reasonably believe this Policy has been violated.'] },
    ],
  },
  deletion: {
    title: 'Delete your account',
    intro: 'You can delete your VoxPilot account yourself, at any time, from the web app or the mobile app. This page explains how, and what is deleted.',
    sections: [
      { id: 'how', h: '1. How to delete your account', p: ['Web: sign in, open Settings → Profile & security, choose “Delete my account…”, enter your password and type DELETE.', 'Mobile app: sign in, open More, tap your name at the top (Profile & settings), scroll down and tap “Delete account”, enter your password and type DELETE.', 'If you can no longer sign in, reset your password from the sign-in page first, or send a deletion request through the Contact page from the email address of the account.'] },
      { id: 'what', h: '2. What is deleted', p: ['Immediately: your account, sign-in details, active sessions, personal notifications and your membership of every workspace. Records you created inside a workspace that other people still use (for example contacts or calls) stay with that workspace but are no longer linked to you.', 'If you are the only member of a workspace, that workspace is closed straight away (calls, campaigns and the website widget stop, and any subscription is cancelled) and it is erased with all its contacts, calls, recordings, transcripts, files and settings 30 days later. Within those 30 days the workspace can be reopened on request if the deletion was a mistake.'] },
      { id: 'owners', h: '3. Workspaces with other members', p: ['If you are the only owner of a workspace that still has other members, make another member an owner first (Team → change role), or remove the other members. Then delete your account.'] },
      { id: 'kept', h: '4. What may be kept', p: ['Payment records and security audit logs may be kept for as long as the law requires (for example for tax purposes). Data uploaded by a business that called you belongs to that business; contact them to have it removed.'] },
    ],
  },
};

export default function LegalPage({ kind = 'terms' }: { kind?: Kind }) {
  const doc = DOCS[kind];
  return (
    <div className="bg-white">
      <PublicNav dark={false} />
      <div className="border-b border-ink-100 bg-gradient-to-b from-brand-50 to-white pb-12 pt-32">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="flex items-center gap-2 text-sm font-medium text-brand-700">
            <FileText size={16} /> Legal
          </div>
          <h1 className="mt-2 font-display text-4xl font-bold text-ink-950">{doc.title}</h1>
          <p className="mt-2 text-sm text-ink-500">Last updated {kind === 'deletion' ? 'December' : 'November'} 2026</p>
          {kind !== 'deletion' && (
            <div className="mt-6 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <AlertTriangle size={18} className="mt-0.5 shrink-0" />
              <span>
                <b>Template — have qualified counsel review before publishing.</b> This document is a starting point for operators of the VoxPilot platform and is not legal advice.
              </span>
            </div>
          )}
          <div className="mt-6 flex flex-wrap gap-2">
            {(['terms', 'privacy', 'aup', 'deletion'] as Kind[]).map((k) => (
              <Link key={k} to={k === 'aup' ? '/acceptable-use' : k === 'deletion' ? '/delete-account' : `/${k}`} className={cn('rounded-full px-3.5 py-1.5 text-sm font-medium', k === kind ? 'bg-brand-600 text-white' : 'bg-ink-100 text-ink-600 hover:bg-ink-200')}>
                {DOCS[k].title}
              </Link>
            ))}
          </div>
        </div>
      </div>
      <div className="mx-auto grid max-w-6xl gap-12 px-4 py-14 sm:px-6 lg:grid-cols-[220px_1fr]">
        <aside className="hidden lg:block">
          <nav className="sticky top-8 space-y-1 text-sm">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-400">On this page</div>
            {doc.sections.map((s) => (
              <a key={s.id} href={`#${s.id}`} className="block rounded-lg px-2 py-1.5 text-ink-600 hover:bg-ink-50 hover:text-brand-700">
                {s.h}
              </a>
            ))}
          </nav>
        </aside>
        <article className="max-w-3xl">
          <p className="text-lg leading-relaxed text-ink-700">{doc.intro}</p>
          {doc.sections.map((s) => (
            <section key={s.id} id={s.id} className="mt-10 scroll-mt-24">
              <h2 className="font-display text-xl font-bold text-ink-950">{s.h}</h2>
              {s.p.map((p, i) => (
                <p key={i} className="mt-3 leading-relaxed text-ink-600">
                  {p}
                </p>
              ))}
            </section>
          ))}
        </article>
      </div>
    </div>
  );
}
