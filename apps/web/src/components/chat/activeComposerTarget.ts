import { Atom } from "effect/reactivity";
import { useEffect, useRef } from "react";

import { composerTargetKey, type ComposerThreadTarget } from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";

export const lastInteractedComposerTargetAtom = Atom.make<string | null>(null);

export function recordInteractedComposerTarget(target: ComposerThreadTarget): void {
  const key = composerTargetKey(target);
  if (appAtomRegistry.get(lastInteractedComposerTargetAtom) !== key) {
    appAtomRegistry.set(lastInteractedComposerTargetAtom, key);
  }
}

export function useTrackQueuedEditTarget(isEditing: boolean, target: ComposerThreadTarget): void {
  const targetKey = isEditing ? composerTargetKey(target) : null;
  const previousTargetKeyRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records newly opened queued-run edits in the active composer target atom
  useEffect(() => {
    if (targetKey !== null && targetKey !== previousTargetKeyRef.current) {
      recordInteractedComposerTarget(target);
    }
    previousTargetKeyRef.current = targetKey;
  }, [target, targetKey]);
}
