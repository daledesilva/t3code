import { Atom } from "effect/reactivity";

import { composerTargetKey, type ComposerThreadTarget } from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";

export const lastInteractedComposerTargetAtom = Atom.make<string | null>(null);

export function recordInteractedComposerTarget(target: ComposerThreadTarget): void {
  const key = composerTargetKey(target);
  if (appAtomRegistry.get(lastInteractedComposerTargetAtom) !== key) {
    appAtomRegistry.set(lastInteractedComposerTargetAtom, key);
  }
}
