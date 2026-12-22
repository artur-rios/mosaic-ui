// A PNG of an SVG (UC-27 step 2, FR-DG-07): the web view draws the SVG as an image, which runs and loads nothing (NFR-19),
// on a canvas, and encodes the canvas. Drawn at twice the SVG's size, so the image stays sharp on a dense screen or
// in a printed page.

/** How many pixels of the PNG each CSS pixel of the SVG becomes. */
export const PNG_SCALE = 2;

/** The PNG of `svg`, whose size is `width` by `height` CSS pixels, at `scale` times that. */
export async function rasterizeSvg(svg: string, width: number, height: number, scale = PNG_SCALE): Promise<Uint8Array> {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const context = canvas.getContext('2d');
  if (context === null) {
    throw new Error('No canvas to draw the image on.');
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const png = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/png');
  });
  if (png === null) {
    throw new Error('The image could not be encoded.');
  }
  return new Uint8Array(await png.arrayBuffer());
}
