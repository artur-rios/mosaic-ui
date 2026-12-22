// The formats a diagram or a drawing exports to (UC-27 step 1, FR-DG-07, FR-DG-08).

export type ImageFormat = 'png' | 'svg';

export const IMAGE_FORMATS: readonly ImageFormat[] = ['png', 'svg'];

export const IMAGE_MEDIA_TYPES: Readonly<Record<ImageFormat, string>> = { png: 'image/png', svg: 'image/svg+xml' };
