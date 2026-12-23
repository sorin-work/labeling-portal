import type { Page } from '@playwright/test';

import { expect } from './fixtures';

/** A point on the picture, in its own pixels. */
export type Spot = [x: number, y: number];

/** The size of the demo pictures. */
const WIDTH = 640;

/** Where a spot of the picture is on the screen, whatever size it is shown at. */
async function onScreen(page: Page, [x, y]: Spot) {
  const box = await page.getByAltText('Task to label').boundingBox();
  if (!box) throw new Error('The picture is not there.');
  const scale = box.width / WIDTH;
  return { x: box.x + x * scale, y: box.y + y * scale };
}

/** Presses the pointer, moves it in steps as a hand does, and lets go. */
export async function drag(page: Page, from: Spot, to: Spot) {
  const picture = page.getByAltText('Task to label');
  await picture.scrollIntoViewIfNeeded();
  const [start, end] = [await onScreen(page, from), await onScreen(page, to)];
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
}

/** The picture is there and has been measured: boxes can be drawn. */
export async function pictureReady(page: Page) {
  await expect(page.getByRole('button', { name: 'New box' })).toBeEnabled();
}

export type Box = { x: number; y: number; w: number; h: number; label: string };

/** Boxes drawn with the pointer end on whole screen pixels, so they are a little off. */
export const near = ({ x, y, w, h, label }: Box) => ({
  x: expect.closeTo(x, -0.7),
  y: expect.closeTo(y, -0.7),
  w: expect.closeTo(w, -0.7),
  h: expect.closeTo(h, -0.7),
  label,
});
