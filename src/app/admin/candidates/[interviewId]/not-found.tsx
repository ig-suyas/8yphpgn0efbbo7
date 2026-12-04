// An unknown or already deleted interview, inside the admin layout (admins only reach this; everyone
// else gets the site's ordinary 404 from the proxy).
import { NotFoundBlock } from "@/components/admin/states";

export default function CandidateNotFound() {
  return <NotFoundBlock homeHref="/admin/candidates" headingAs="h1" />;
}
