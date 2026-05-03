declare module "imagetracerjs" {
  type PaletteColor = {
    r: number;
    g: number;
    b: number;
    a: number;
  };

  export type ImageTracerOptions = {
    colorsampling?: number;
    numberofcolors?: number;
    colorquantcycles?: number;
    pathomit?: number;
    rightangleenhance?: boolean;
    ltres?: number;
    qtres?: number;
    linefilter?: boolean;
    strokewidth?: number;
    scale?: number;
    roundcoords?: number;
    pal?: PaletteColor[];
  };

  export interface ImageTracerApi {
    imagedataToSVG(
      imageData: ImageData,
      options?: string | ImageTracerOptions,
    ): string;
  }

  const ImageTracer: ImageTracerApi;
  export default ImageTracer;
}
