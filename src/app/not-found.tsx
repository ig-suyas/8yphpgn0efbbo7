// The app's 404 page. Also what non-admins see on /admin (by design, the same page as any missing URL).
import { NotFoundBlock } from "@/components/admin/states";

export default function NotFound() {
  return (
    <main className="flex flex-1 items-center justify-center bg-paper px-4 py-16">
      <NotFoundBlock />
    </main>
  );
}
