// Loading placeholder: a flat fill that breathes (opacity only). Size it like the content it stands for.
export function Skeleton({ className = "" }: { className?: string }) {
  return <span aria-hidden className={`skeleton block ${className}`} />;
}

/** Several text lines, the last one shorter. */
export function SkeletonText({ lines = 2, className = "" }: { lines?: number; className?: string }) {
  return (
    <span aria-hidden className={`flex flex-col gap-2 ${className}`}>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className={`skeleton block h-4 ${i === lines - 1 ? "w-7/12" : "w-full"}`} />
      ))}
    </span>
  );
}
