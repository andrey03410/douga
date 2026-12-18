import { effectiveLimit, freshUser, kanameEnv } from "@/server/kaname";
import { usageForSubject } from "@/server/kaname-usage";

const gb = (n: number) => (n / 1e9).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + " ГБ";

export async function KanameUsage({ userId }: { userId: string }) {
  const { grant } = await freshUser(userId);
  if (!grant) return null;
  const { storageBytes, counts } = await usageForSubject(grant.subject);
  const number = (n: number) => n.toLocaleString("ru-RU");
  const used = (n: number, cap: number | null) => cap === null ? number(n) : `${number(n)} из ${number(cap)}`;
  // Kaname 06: one pool for all sites. Douga's own bytes are measured live here.
  const shared = grant.storage;
  const otherSites = shared ? Math.max(0, shared.usedBytes - (shared.byService.douga ?? 0)) : 0;
  const total = storageBytes + otherSites;
  return <section className="panel"><h2>Мои лимиты Douga</h2>
    <p>Хранилище Douga · {gb(storageBytes)}</p>
    {shared ? <p>Общее хранилище всех сервисов · {gb(total)}{shared.poolBytes === null ? " · без лимита" : ` из ${gb(shared.poolBytes)} · свободно ${gb(Math.max(0, shared.poolBytes - total))}`}</p>
      : <p>Лимит хранилища · {effectiveLimit(grant, "storageBytes") === null ? "без лимита" : gb(effectiveLimit(grant, "storageBytes")!)}</p>}
    <p>Проекты · {used(counts.projects, effectiveLimit(grant, "projects"))}</p>
    <p>HTML-публикации · {used(counts.publications, effectiveLimit(grant, "publications"))}</p>
    <a href={kanameEnv("KANAME_PUBLIC_URL")}>Общий кабинет Kaname</a>
  </section>;
}
