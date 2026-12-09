import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, Section } from "@/components/marketing/legal";
import { LEGAL, SUBPROCESSORS } from "@/lib/legal";

export const metadata: Metadata = {
  title: "Security",
  description: "How RE-IQ protects owners' and asset managers' data: what's in place today, what's on our roadmap, and who helps us run the service.",
};

/** Only what's live goes under "In place today". Roadmap items stay labeled until they ship. */
const LIVE = [
  { title: "Your data is kept separate", body: "Each customer's data is isolated in our database, so one organization can't see another's. Automated tests check this before we release changes to data or access." },
  { title: "Encrypted in transit and at rest", body: "Every connection uses HTTPS, and browsers are told to always use it (HSTS). Stored data is encrypted." },
  { title: "Careful sign-in", body: "New accounts confirm their email address. You can also sign in with Google or Microsoft. Repeated sign-in attempts are limited to slow down password guessing." },
  { title: "Errors monitored, without personal data", body: "We're alerted when something breaks. Before anything reaches our error monitoring, email addresses are removed and people appear only as an anonymous ID; IP addresses aren't stored." },
  { title: "Hosted in the United States", body: "The app, database and file storage run in the US." },
  { title: "Built on audited infrastructure", body: "Our database, sign-in and file storage run on Supabase, which is independently audited for SOC 2 Type 2. RE-IQ hasn't had its own SOC 2 audit yet; that's on our roadmap." },
  { title: "Reports read without resident names", body: "Spreadsheet reports are read with Anthropic's Claude, which doesn't train on the data we send it. Resident names, contact details and bank account numbers are removed when a report is read: never in the figures we extract, our logs, or what we send to Claude. Original files are kept as uploaded, privately." },
];

const ROADMAP = [
  "Multi-factor sign-in.",
  "A set retention period: original files deleted automatically after a fixed time, and everything deleted on a fixed schedule after an account closes.",
  "An independent security review.",
  "SOC 2.",
];

export default function SecurityPage() {
  return (
    <LegalPage
      eyebrow="Trust"
      title="Security"
      dateLabel="Last updated"
      intro={
        <p>
          You trust us with your properties&apos; financials. This page explains, in plain English, how we protect them today and what we&apos;re working on next. It describes
          only what is actually in place; everything else is labeled as roadmap.{" "}
          <Link href="/docs/security">Read the full security docs</Link>.
        </p>
      }
    >
      <Section title="In place today">
        <div className="grid gap-3 sm:grid-cols-2">
          {LIVE.map((item) => (
            <div key={item.title} className="rounded-lg border border-border bg-surface p-4">
              <h3 className="text-[14px] font-semibold text-fg">{item.title}</h3>
              <p className="mt-1.5 text-[13px] leading-[1.6] text-fg-2">{item.body}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section id="retention" title="How long we keep your reports">
        <p>
          When a report is uploaded, we keep three things: the original file, a record of who uploaded it and when, and the figures we read from it. Here&apos;s how long each
          one stays.
        </p>
        <ul>
          <li>
            <strong>While your account is open:</strong> reports are kept, privately, until you delete them. There&apos;s no automatic deletion yet (see the roadmap below).
          </li>
          <li>
            <strong>Delete anything, anytime:</strong> an owner can delete one report, a whole property with all its reports, or the account. The original file and the figures
            read from it are deleted right away, not archived.
          </li>
          <li>
            <strong>Deleting your account:</strong> if you&apos;re the organization&apos;s last owner, everything goes with it: every property, report and file, and access for
            your team and property managers.
          </li>
          <li>
            <strong>While a file is checked:</strong> uploads wait in a separate private area while we check them, and are removed from it once the check finishes.
          </li>
          <li>
            <strong>Backups:</strong> our database provider keeps backups for recovery. A deleted record can remain in a backup until that backup expires on its regular schedule.
          </li>
        </ul>
      </Section>

      <Section title="On our roadmap">
        <p>
          <strong>Not yet live.</strong> These are planned, and we&apos;ll move each one up to &quot;In place today&quot; only once it&apos;s done.
        </p>
        <ul>
          {ROADMAP.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </Section>

      <Section id="subprocessors" title="Who helps us run RE-IQ">
        <p>
          These companies process data on our behalf to provide the service (our subprocessors). Each one only handles what its job needs, and each publishes how it protects
          data, including its own audits and certifications.
        </p>
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-border bg-surface">
                <th scope="col" className="px-3 py-2 font-medium text-fg">Company</th>
                <th scope="col" className="px-3 py-2 font-medium text-fg">What it does for us</th>
                <th scope="col" className="px-3 py-2 font-medium text-fg">Where</th>
                <th scope="col" className="px-3 py-2 font-medium text-fg">Their security</th>
              </tr>
            </thead>
            <tbody>
              {SUBPROCESSORS.map((s) => (
                <tr key={s.name} className="border-b border-border/70 last:border-b-0">
                  <td className="px-3 py-2 font-medium whitespace-nowrap text-fg">{s.name}</td>
                  <td className="px-3 py-2">{s.purpose}</td>
                  <td className="px-3 py-2">{s.location}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <a href={s.security} target="_blank" rel="noopener noreferrer">
                      {new URL(s.security).hostname.replace(/^www\./, "")}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          How we handle personal information is in our <Link href="/privacy">Privacy Policy</Link>.
        </p>
      </Section>

      <Section title="Report a security issue">
        <p>
          If you think you&apos;ve found a security problem, email <a href={`mailto:${LEGAL.securityEmail}`}>{LEGAL.securityEmail}</a> with the details. Please don&apos;t
          test against other customers&apos; data or share the issue publicly until we&apos;ve fixed it. We&apos;ll acknowledge your report and keep you updated.
        </p>
      </Section>
    </LegalPage>
  );
}
