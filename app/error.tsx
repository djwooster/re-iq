"use client";

export default function Error({ retry }: { retry: () => void }) {
  return (
    <main className="mx-auto max-w-lg px-6 py-16">
      <h1 className="text-[15px] font-semibold text-fg">We couldn&apos;t verify your data</h1>
      <p className="mt-2 text-xs text-fg-2">This view is unavailable because we couldn&apos;t confirm that its data is complete. Please try again shortly.</p>
      <button type="button" onClick={retry} className="mt-4 rounded-md bg-brand px-3 py-2 text-xs font-medium text-brand-fg">Try again</button>
    </main>
  );
}
