"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Icon, LogoMark, type IconName } from "@/components/icons";
import { ThemeToggle } from "@/components/theme-toggle";

type Station = { id: string; name: string; status: string };

type Props = {
  userName: string;
  stations: Station[];
  setMode: (fd: FormData) => Promise<void>;
  signOut: () => Promise<void>;
  children: React.ReactNode;
};

/** Simple mode: four big tabs, one station picker, a switch to Advanced. */
export function EasyShell({ userName, stations, setMode, signOut, children }: Props) {
  const pathname = usePathname() ?? "/dashboard";
  const params = useSearchParams();
  const router = useRouter();
  const current = stations.find((s) => s.id === params?.get("s")) ?? stations[0] ?? null;
  const q = current ? `?s=${current.id}` : "";

  const tabs: { href: string; label: string; icon: IconName; active: boolean }[] = [
    { href: `/dashboard${q}`, label: "My radio", icon: "radio", active: pathname === "/dashboard" },
    { href: `/dashboard/easy/music${q}`, label: "Music", icon: "library", active: pathname.startsWith("/dashboard/easy/music") },
    { href: `/dashboard/easy/live${q}`, label: "Go live", icon: "mic", active: pathname.startsWith("/dashboard/easy/live") },
    { href: `/dashboard/easy/sounds${q}`, label: "Ads", icon: "volume", active: pathname.startsWith("/dashboard/easy/sounds") },
    { href: `/dashboard/easy/podcasts${q}`, label: "Podcasts", icon: "podcast", active: pathname.startsWith("/dashboard/easy/podcasts") },
  ];

  return (
    <div className="easy-shell">
      <header className="easy-top">
        <Link href={`/dashboard${q}`} className="easy-brand" aria-label="OpenRadio home">
          <LogoMark size={28} />
          <span>OpenRadio</span>
        </Link>

        {stations.length > 0 ? (
          <label className="easy-picker">
            <span className="sr-only">Choose your radio</span>
            <select
              value={current?.id ?? ""}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "__new") router.push("/dashboard/easy/new");
                else router.push(`${pathname}?s=${v}`);
              }}
            >
              {stations.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.status === "ACTIVE" ? "● " : "○ "}
                  {s.name}
                </option>
              ))}
              <option value="__new">+ Create a new radio</option>
            </select>
          </label>
        ) : null}

        <div className="easy-top-actions">
          <form action={setMode}>
            <input type="hidden" name="mode" value="advanced" />
            <button type="submit" className="easy-mode-btn" title="Show every setting (for experts)">
              <Icon name="settings" size={16} /> Advanced mode
            </button>
          </form>
          <ThemeToggle />
          <form action={signOut}>
            <button type="submit" className="studio-icon-btn" aria-label={`Sign out (${userName})`} title="Sign out">
              <Icon name="logout" size={18} />
            </button>
          </form>
        </div>
      </header>

      {stations.length > 0 ? (
        <nav className="easy-tabs" aria-label="Main">
          {tabs.map((t) => (
            <Link key={t.label} href={t.href} className={`easy-tab${t.active ? " is-active" : ""}`} aria-current={t.active ? "page" : undefined}>
              <Icon name={t.icon} size={22} />
              <span>{t.label}</span>
            </Link>
          ))}
        </nav>
      ) : null}

      <main id="main" className="easy-main">{children}</main>
    </div>
  );
}
