export const VIEWPORTS = [
  { width: 360, height: 740 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
] as const;

/** Desktop layouts: the usual laptop size, and the smallest window that gets them. */
export const DESKTOP = { width: 1440, height: 900 } as const;
export const SMALL_DESKTOP = { width: 1024, height: 640 } as const;
