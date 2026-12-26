import type { Page } from "@playwright/test";

/**
 * Nothing is moving or fading: panels slide, menus zoom in, colours fade between themes. An
 * animation is not waited for only when it never ends, by its iterations and by its end time: a
 * spinner or a pulsing skeleton.
 */
export async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== "running" ||
          (animation.effect?.getTiming().iterations === Infinity && animation.effect.getComputedTiming().endTime === Infinity),
      ),
  );
}
