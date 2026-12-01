import { notFound, redirect } from "next/navigation";
import { currentUser } from "@/auth";
import { can } from "@/lib/domain/permissions";
import {
  getStudioProject,
  studioProjectMetadata,
  StudioError,
  validateStudioProject,
} from "@/server/studio";
import { StudioWorkspace } from "../StudioWorkspace";
import { StudioSetup } from "../Setup";
import { hibikiEnabled } from "@/server/hibiki/config";
import "../studio.css";
export const dynamic = "force-dynamic";
export default async function StudioPage({
  params,
}: {
  params: { id: string };
}) {
  const user = await currentUser();
  if (!user) redirect("/login");
  let metadata;
  try {
    // Task 39 (P04): links deleted or restored in Hibiki show up in the validation on open.
    if (hibikiEnabled()) await validateStudioProject(user.id, params.id);
    metadata = studioProjectMetadata(
      await getStudioProject(user.id, params.id),
    );
  } catch (error) {
    if (error instanceof StudioError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  return (
    <main className="container studio-workspace">
      <StudioWorkspace initial={metadata} htmlOnly={user.role === "kaname-user" || user.role === "kaname-admin"} isAdmin={can(user.role, "render:run")} hibiki={hibikiEnabled()} />
      <StudioSetup email={user.email} />
    </main>
  );
}
