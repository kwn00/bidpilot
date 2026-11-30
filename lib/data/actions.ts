"use server";

import type { Profile } from "../domain/types";
import type { SaveProfileResult, ToggleWatchResult } from "./source";

// STUBS with the final signatures the UI calls. The auth agent replaces the
// bodies: validate input, require a signed-in user, write with the user's
// session (RLS), then revalidate the affected pages.

const SIGN_IN_TO_SAVE = "로그인하면 저장할 수 있어요.";

export async function saveProfile(profile: Profile): Promise<SaveProfileResult> {
  void profile;
  return { ok: false, error: SIGN_IN_TO_SAVE };
}

export async function toggleWatch(bidId: string): Promise<ToggleWatchResult> {
  void bidId;
  return { ok: false, error: SIGN_IN_TO_SAVE };
}
