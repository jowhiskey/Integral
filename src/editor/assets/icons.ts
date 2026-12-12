// Command icons for the suggestion surface (authored in the design tool,
// landed as inline SVG markup). Strokes/fills are currentColor, so host CSS
// controls the color; the authored clipPath ids (clip0, clip1, ...) are
// normalized per inlined instance (clip-<icon>-<seq>-<n>) so several instances
// in one document never collide.

export const ICON_NAMES = ['tab', 'root', 'squareroot', 'subscript', 'superscript', 'fraction'] as const;

export type IconName = (typeof ICON_NAMES)[number];

/** The authored markup per icon, exactly as exported (single root <svg>). */
const RAW: Record<IconName, string> = {
  tab: `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><defs><clipPath id="clip0" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-16 -916)" x="16" y="916" width="20" height="20"/>
</clipPath><clipPath id="clip1" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-16 -916)" x="18" y="918" width="16" height="16"/>
</clipPath></defs><g clip-path="url(#clip0)"><g clip-path="url(#clip1)">
	<rect fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-16 -916)" x="18.5" y="918.5" width="15" height="15"/>
	<path fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-16 -916)" d="M21 926.00006L30 926.00006"/>
	<path fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-16 -916)" d="M27 923.00006L30 926.00006L27 929.00006"/>
	<path fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-16 -916)" d="M30.5 921.00006L30.5 931.00006"/>
</g></g></svg>`,
  root: `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><defs><clipPath id="clip0" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-160 -816)" x="160" y="816" width="20" height="20"/>
</clipPath><clipPath id="clip1" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-160 -816)" x="162" y="818" width="16" height="16"/>
</clipPath><clipPath id="clip2" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-160 -816)" x="162" y="818" width="16" height="16"/>
</clipPath></defs><g clip-path="url(#clip0)"><g clip-path="url(#clip1)">
	<rect fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-160 -816)" x="171.49998" y="827.5" width="6" height="6"/>
	<rect fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-160 -816)" x="162.5" y="818.5" width="5" height="5"/>
<g clip-path="url(#clip2)">
	<rect fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-160 -816)" x="171.49998" y="827.5" width="6" height="6"/>
</g>
	<path fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-160 -816)" d="M162 828L164 828L166 834L170 822L178 822"/>
</g></g></svg>`,
  squareroot: `<svg xmlns="http://www.w3.org/2000/svg" width="20.000008" height="20" viewBox="0 0 20.000008 20"><defs><clipPath id="clip0" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-124 -816)" x="124.00001" y="816" width="20.000008" height="20"/>
</clipPath><clipPath id="clip1" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-124 -816)" x="126.00001" y="818" width="16.000008" height="16"/>
</clipPath></defs><g clip-path="url(#clip0)"><g clip-path="url(#clip1)">
	<rect fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-124 -816)" x="135.5" y="827.5" width="6" height="6"/>
	<path fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-124 -816)" d="M126.00001 828L128 828L130 834L134 822L142 822"/>
	<path fill="#26282C" transform="translate(-124 -816)" d="M126.03516 825.79883L126.03516 825.19824C126.79493 824.44629 127.44434 823.78027 127.98341 823.2002C128.52441 822.62012 128.93457 822.09473 129.21387 821.62402C129.49512 821.15137 129.63574 820.71094 129.63574 820.30273C129.63574 819.86328 129.51562 819.50391 129.27539 819.22461C129.03516 818.94336 128.6709 818.80273 128.18262 818.80273C127.86231 818.80273 127.56641 818.89062 127.29493 819.06641C127.02345 819.24219 126.7754 819.46191 126.55079 819.72559L126.00001 819.18652C126.31837 818.82715 126.65919 818.54004 127.02247 818.3252C127.3877 818.1084 127.81446 818 128.30273 818C128.77539 818 129.18359 818.09375 129.52734 818.28125C129.87109 818.46875 130.13477 818.73047 130.31836 819.06641C130.50195 819.40234 130.59375 819.79492 130.59375 820.24414C130.59375 820.74023 130.45605 821.23242 130.18066 821.7207C129.90527 822.20703 129.52734 822.71875 129.04688 823.25586C128.56641 823.79102 128.01465 824.37891 127.39161 825.01953C127.59864 824.99414 127.81446 824.97559 128.03906 824.96387C128.26367 824.95215 128.47559 824.94629 128.6748 824.94629L130.97754 824.94629L130.97754 825.79883L126.03516 825.79883Z"/>
</g></g></svg>`,
  subscript: `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><defs><clipPath id="clip0" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-88 -816)" x="88.000008" y="816" width="20" height="20"/>
</clipPath><clipPath id="clip1" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-88 -816)" x="90.000008" y="818" width="16" height="16"/>
</clipPath></defs><g clip-path="url(#clip0)"><g clip-path="url(#clip1)">
	<rect fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-88 -816)" x="100.50001" y="818.5" width="5" height="5"/>
	<path transform="translate(-88 -816)" d="M91.000008 829.88867L93.546883 825.82617L91.191414 822.11133L92.617195 822.11133L93.656258 823.82617C93.773445 824.02667 93.898445 824.23633 94.031258 824.45508C94.166672 824.67383 94.29818 824.8952 94.425789 825.11914L94.488289 825.11914C94.605476 824.8952 94.722664 824.67383 94.839851 824.45508C94.957039 824.23633 95.074226 824.02667 95.191414 823.82617L96.136726 822.11133L97.511726 822.11133L95.160164 825.9668L97.687508 829.88867L96.265633 829.88867L95.128914 828.08008C94.990891 827.8457 94.848961 827.61133 94.703133 827.37695C94.559898 827.14258 94.419273 826.91339 94.281258 826.68945L94.218758 826.68945C94.078133 826.91339 93.944016 827.13995 93.816414 827.36914C93.688805 827.59833 93.561203 827.83527 93.433601 828.08008L92.378914 829.88867L91.000008 829.88867Z"/>
</g></g></svg>`,
  superscript: `<svg xmlns="http://www.w3.org/2000/svg" width="20.000004" height="20" viewBox="0 0 20.000004 20"><defs><clipPath id="clip0" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-52 -816)" x="51.999996" y="816" width="20.000004" height="20"/>
</clipPath><clipPath id="clip1" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-52 -816)" x="54" y="818" width="16" height="16"/>
</clipPath></defs><g clip-path="url(#clip0)"><g clip-path="url(#clip1)">
	<rect fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-52 -816)" x="64.5" y="828.5" width="5" height="5"/>
	<path transform="translate(-52 -816)" d="M55 829.88867L57.546875 825.82617L55.191406 822.11133L56.617188 822.11133L57.65625 823.82617C57.773438 824.02667 57.898438 824.23633 58.03125 824.45508C58.166668 824.67383 58.298176 824.8952 58.425781 825.11914L58.488281 825.11914C58.605469 824.8952 58.722656 824.67383 58.839844 824.45508C58.957031 824.23633 59.074219 824.02667 59.191406 823.82617L60.136719 822.11133L61.511719 822.11133L59.160156 825.9668L61.6875 829.88867L60.265625 829.88867L59.128906 828.08008C58.990887 827.8457 58.848957 827.61133 58.703125 827.37695C58.559895 827.14258 58.41927 826.91339 58.28125 826.68945L58.21875 826.68945C58.078125 826.91339 57.944012 827.13995 57.816406 827.36914C57.688801 827.59833 57.561199 827.83527 57.433594 828.08008L56.378906 829.88867L55 829.88867Z"/>
</g></g></svg>`,
  fraction: `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><defs><clipPath id="clip0" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-16 -816)" x="16" y="816" width="20" height="20"/>
</clipPath><clipPath id="clip1" clipPathUnits="userSpaceOnUse">
	<rect transform="translate(-16 -816)" x="18" y="818" width="16" height="16"/>
</clipPath></defs><g clip-path="url(#clip0)"><g clip-path="url(#clip1)">
	<path fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-16 -816)" d="M18.000004 825.995L34.000004 825.995"/>
	<rect fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-16 -816)" x="23.500002" y="818.5" width="5" height="5"/>
	<rect fill="none" stroke="#26282C" stroke-width="1" stroke-miterlimit="4" transform="translate(-16 -816)" x="23.500002" y="828.5" width="5" height="5"/>
</g></g></svg>`,
};

let instanceCounter = 0;

/**
 * One icon's SVG markup with the authored color replaced by currentColor and
 * the clip ids made instance-unique. `instance` defaults to a fresh sequence
 * number; pass an explicit one when a stable id is needed.
 */
export function iconSvg(name: IconName, instance: number = instanceCounter++): string {
  return RAW[name]
    .replace(/#26282C/g, 'currentColor')
    .replace(/id="clip(\d+)"/g, `id="clip-${name}-${instance}-$1"`)
    .replace(/url\(#clip(\d+)\)/g, `url(#clip-${name}-${instance}-$1)`);
}

/** Inline one icon instance as an SVG element (HTML-document context — the
 *  suggestion overlay lives in the host's HTML document, not in MathML). */
export function inlineIcon(doc: Document, name: IconName, instance?: number): SVGSVGElement {
  const host = doc.createElement('div');
  host.innerHTML = iconSvg(name, instance);
  const svg = host.firstElementChild;
  if (svg === null || svg.localName !== 'svg') throw new Error(`icon "${name}" did not parse as an <svg> element`);
  return svg as SVGSVGElement;
}
