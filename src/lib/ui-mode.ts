import { cookies } from "next/headers";

export type UiMode = "simple" | "advanced";
export const UI_MODE_COOKIE = "or_mode";

/** Simple mode is the default for everyone; Advanced is opt-in. */
export async function getUiMode(): Promise<UiMode> {
  const store = await cookies();
  return store.get(UI_MODE_COOKIE)?.value === "advanced" ? "advanced" : "simple";
}
