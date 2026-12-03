import Link from "next/link";
import { buttonClass } from "@/components/ui";

// Placeholder home (the landing page is phase 6). Signed-out visitors are sent to /sign-in by the proxy.
export default function Home() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-8 bg-paper px-4">
      <h1 className="font-display text-5xl font-medium tracking-tight text-ink">Workforce</h1>
      <Link href="/start" className={buttonClass}>
        Start an interview
      </Link>
    </main>
  );
}
