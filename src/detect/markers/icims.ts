// iCIMS's markers live in its spec (R48): the portal's wrapper, and the frame an employer page embeds.
import { icimsSpec } from '../../drivers/icims/spec.ts';
import { specMarker } from '../../drivers/kit/spec.ts';

export const icims = specMarker(icimsSpec);
