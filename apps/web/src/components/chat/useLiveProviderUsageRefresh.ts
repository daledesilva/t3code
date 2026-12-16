import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/** Provider usage APIs are rate limited, so agent activity refreshes at most this often. */
const LIVE_USAGE_REFRESH_MIN_INTERVAL_MS = 30_000;

/**
 * Changes whenever a thread running on this provider instance records another item, which
 * includes subagent threads, so it marks the moments an agent has spent more usage.
 */
export function providerActivityKey(
  shells: ReadonlyArray<
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "itemCount" | "runtime">
  >,
  environmentId: EnvironmentId,
  instanceId: ProviderInstanceId,
): string {
  return shells
    .filter(
      (shell) =>
        shell.environmentId === environmentId &&
        shell.runtime !== null &&
        shell.runtime.activeRunId !== null &&
        shell.runtime.providerInstanceId === instanceId,
    )
    .map((shell) => `${shell.id}:${shell.itemCount}`)
    .toSorted()
    .join(",");
}

const providerActivityKeyAtom = Atom.family((key: string) => {
  const [environmentId, instanceId] = JSON.parse(key) as [EnvironmentId, ProviderInstanceId];
  return Atom.make((get) =>
    providerActivityKey(get(environmentThreadShells.threadShellsAtom), environmentId, instanceId),
  ).pipe(Atom.withLabel(`provider-activity:${key}`));
});

const NO_ACTIVITY_ATOM = Atom.make("");

// Shared across cards, so two cards for one provider, or a card that remounts, read it only once.
const lastLiveRefreshAt = new Map<string, number>();

/**
 * Keeps a provider's usage bars live while agents spend it: each burst of activity on that
 * instance asks the server to re-read usage, throttled so bursts share one read. The server's
 * config stream then updates every client.
 */
export function useLiveProviderUsageRefresh(input: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId | null;
  /** Hub pools and HTTP quotas live in shared usage sources, which only a full refresh re-reads. */
  readonly includeSharedSources: boolean;
}) {
  const { environmentId, instanceId, includeSharedSources } = input;
  const activityKey = useAtomValue(
    instanceId === null
      ? NO_ACTIVITY_ATOM
      : providerActivityKeyAtom(JSON.stringify([environmentId, instanceId])),
  );
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const throttleKey = JSON.stringify([environmentId, instanceId, includeSharedSources]);
  const refreshUsage = useStableCallback(() => {
    if (instanceId === null) return;
    lastLiveRefreshAt.set(throttleKey, Date.now());
    void refreshProviders({
      environmentId,
      input: { limitsOnly: true, ...(includeSharedSources ? {} : { instanceId }) },
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server to re-read provider usage after agent activity, throttled by a timer
  useEffect(() => {
    if (activityKey === "" || !canRefresh) return;
    // Measured from the last read, so a steady stream of activity still refreshes on schedule.
    const wait = Math.max(
      0,
      (lastLiveRefreshAt.get(throttleKey) ?? 0) + LIVE_USAGE_REFRESH_MIN_INTERVAL_MS - Date.now(),
    );
    const timer = window.setTimeout(() => {
      // Another card for this provider may have read it while this one waited.
      if (
        Date.now() - (lastLiveRefreshAt.get(throttleKey) ?? 0) <
        LIVE_USAGE_REFRESH_MIN_INTERVAL_MS
      ) {
        return;
      }
      refreshUsage();
    }, wait);
    return () => window.clearTimeout(timer);
  }, [activityKey, canRefresh, refreshUsage, throttleKey]);
}
