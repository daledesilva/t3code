import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { FollowOnQueueSection } from "./FollowOnQueue";
import type { FollowOnQueueItem } from "./followOnQueue.logic";

const environmentId = EnvironmentId.make("env-local");

// The head runs and stays first; each other thread waits on the one above it.
function queueItems(order: ReadonlyArray<string>): ReadonlyArray<FollowOnQueueItem> {
  return order.map((id, index) => ({
    id: ThreadId.make(id),
    environmentId,
    title: `${id} thread`,
    branch: null,
    isRunning: index === 0,
    status: index === 0 ? "working" : "waiting",
    startAfterThreadId: index === 0 ? null : ThreadId.make(order[index - 1]!),
  }));
}

it("reorders a queued thread grabbed by its title and keeps the dropped order", async () => {
  const onReorderQueue = vi.fn(() => new Promise<boolean>(() => {}));
  const section = (order: ReadonlyArray<string>) => (
    <FollowOnQueueSection
      section="before"
      environmentId={environmentId}
      beforeQueue={queueItems(order)}
      afterQueue={[]}
      onReorderQueue={onReorderQueue}
    />
  );
  await using screen = await render(section(["head", "first", "second", "third"]));
  const shownOrder = () =>
    Array.from(screen.container.querySelectorAll("[data-follow-on-queue-item]"), (row) =>
      row.getAttribute("data-testid")?.replace("follow-on-queue-item-", ""),
    );
  const title = (id: string) =>
    screen.getByRole("button", { name: `${id} thread`, exact: true }).element() as HTMLElement;

  // A click without movement opens the thread.
  await act(async () => {
    title("second").click();
  });
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-local/second"));

  const from = title("third").getBoundingClientRect();
  const to = title("first").getBoundingClientRect();
  const x = from.left + from.width / 2;
  const startY = from.top + from.height / 2;
  const endY = to.top + to.height / 2;
  const pointer = (target: EventTarget, type: string, y: number) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: x,
        clientY: y,
      }),
    );
  await act(async () => {
    pointer(title("third"), "pointerdown", startY);
  });
  for (let step = 1; step <= 10; step += 1) {
    await act(async () => {
      pointer(document, "pointermove", startY + ((endY - startY) * step) / 10);
    });
  }
  await act(async () => {
    pointer(document, "pointerup", endY);
    title("third").click();
  });

  expect(onReorderQueue).toHaveBeenCalledWith({
    movedThreadId: "third",
    targetList: "before",
    targetIndex: 1,
  });
  // The release's click must not open the dragged thread.
  expect(screen.router?.state.location.pathname).toBe("/env-local/second");
  // The start-after updates are still pending, yet the row stays where it was dropped.
  expect(shownOrder()).toEqual(["head", "third", "first", "second"]);
  await screen.rerender(section(["head", "third", "first", "second"]));
  expect(shownOrder()).toEqual(["head", "third", "first", "second"]);
});
