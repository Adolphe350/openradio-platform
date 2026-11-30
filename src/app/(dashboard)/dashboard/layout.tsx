import { Suspense } from "react";

import { signOutAction } from "@/app/(auth)/auth-actions";
import { isSuperAdminEmail } from "@/lib/admin";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { getUiMode } from "@/lib/ui-mode";

import { DashboardShell } from "@/components/dashboard-shell";
import { EasyShell } from "@/components/easy/easy-shell";
import { setUiModeAction } from "./easy/actions";
import "./easy/easy.css";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await requireUser();
  const stations = await db.station.findMany({
    where: { ownerId: user.id },
    select: { id: true, name: true, slug: true, status: true },
    orderBy: { createdAt: "desc" },
  });

  if ((await getUiMode()) === "simple") {
    return (
      <Suspense fallback={<main className="easy-main">{children}</main>}>
        <EasyShell
          userName={user.name}
          stations={stations.map((s) => ({ id: s.id, name: s.name, status: String(s.status) }))}
          setMode={setUiModeAction}
          signOut={signOutAction}
        >
          {children}
        </EasyShell>
      </Suspense>
    );
  }

  return (
    <DashboardShell
      userName={user.name}
      userEmail={user.email}
      isSuperAdmin={isSuperAdminEmail(user.email)}
      stations={stations.map((s) => ({ ...s, status: String(s.status) }))}
      switchToSimple={setUiModeAction}
    >
      {children}
    </DashboardShell>
  );
}
