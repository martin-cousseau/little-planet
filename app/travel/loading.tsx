export default function TravelLoading() {
  return (
    <main
      role="status"
      aria-live="polite"
      aria-label="Loading Travel Planet"
      className="fixed inset-0 flex h-[100dvh] w-screen items-center justify-center overflow-hidden bg-[#050711] text-[#f7f4ed]"
    >
      <div className="flex flex-col items-center gap-3">
        <span
          aria-hidden="true"
          className="h-10 w-10 rounded-full border border-[#83caec]/35 bg-[#0d3b5c]/45 shadow-[0_0_28px_rgba(131,202,236,0.22)]"
        />
        <span className="text-xs font-medium tracking-wide text-[#ebf0f6]/70">
          Opening Travel Planet…
        </span>
      </div>
    </main>
  );
}
