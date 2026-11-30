import { redirect } from "next/navigation";

/** Old address: the page moved to /dashboard/easy/sounds (ad blockers hide "/ads/"). */
export default async function OldAdsPage({ searchParams }: { searchParams: Promise<{ s?: string }> }) {
  const { s } = await searchParams;
  redirect(`/dashboard/easy/sounds${s ? `?s=${encodeURIComponent(s)}` : ""}`);
}
