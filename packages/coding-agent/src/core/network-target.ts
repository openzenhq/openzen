/**
 * Canonical network targets and public/private host classification.
 *
 * The classifier is adapted from oh-my-pi's approval target handling (MIT; see
 * THIRD-PARTY-NOTICES.txt) to OpenZen's canonical URL rules: hostname case is normalized,
 * fragments are dropped, userinfo is rejected, and only http(s) URLs may use origin or host
 * scopes. Matching and grants compare canonical values, never raw tool arguments.
 */

/** Private IPv4 ranges as `[first octet, second octet low, high]`; 224+ is private too. */
const PRIVATE_IPV4: readonly (readonly [number, number, number])[] = [
	[0, 0, 255],
	[10, 0, 255],
	[127, 0, 255],
	[192, 168, 168],
	[172, 16, 31],
	[169, 254, 254],
	[100, 64, 127],
];

function parseIPv4(hostname: string): readonly number[] | undefined {
	const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
	if (!match) return undefined;
	// Match oh-my-pi's classifier: an octet outside 0-255 still enters the IPv4 branch. A first
	// octet of 224+ is private, so invalid IPv4-shaped names fail closed rather than defaulting public.
	return match.slice(1).map(Number);
}

/**
 * Classify a URL hostname as reachable public space or private/intranet space.
 *
 * This preserves oh-my-pi's rules: private IPv4 ranges, 224+, single-label and
 * `.local`/`.localhost`/`.internal` intranet names, and loopback, link-local, unique-local,
 * and v4-mapped IPv6 literals.
 */
export function classifyNetworkHost(hostname: string): "public" | "private" {
	const host = hostname
		.trim()
		.toLowerCase()
		.replace(/^\[(.*)\]$/, "$1")
		.replace(/\.+$/, "");
	// Intranet names: a single label, or a reserved local suffix.
	if (!host.includes(".") || /\.(local|localhost|internal)$/.test(host)) return "private";
	const ipv4 = parseIPv4(host);
	if (ipv4) {
		const [first, second] = ipv4;
		if (first >= 224) return "private";
		return PRIVATE_IPV4.some(([rangeFirst, low, high]) => first === rangeFirst && second >= low && second <= high)
			? "private"
			: "public";
	}
	if (!host.includes(":")) return "public";
	// IPv6 literals: loopback, link-local, unique-local, and v4-mapped ranges are private.
	return host === "::1" || /^(fe80:|fc|fd|::ffff:)/.test(host) ? "private" : "public";
}

/**
 * Parse and canonicalize a network target URL.
 *
 * The result keeps the path and query, lowercases the hostname through the WHATWG URL parser,
 * drops the fragment, and normalizes default ports. Userinfo is rejected because a grant must
 * never cover credentials. Origin and host scopes are http(s)-only; other schemes use url scope.
 */
export function canonicalizeNetworkUrl(rawUrl: string, scope: "url" | "origin" | "host"): string {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		throw new Error("the network target is not an absolute URL");
	}
	if (url.username !== "" || url.password !== "") {
		throw new Error("the network target must not contain userinfo");
	}
	if (scope !== "url" && url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("origin and host scopes require an http(s) URL");
	}
	if ((scope === "origin" || scope === "host") && url.hostname === "") {
		throw new Error("origin and host scopes require a hostname");
	}
	url.hash = "";
	return url.href;
}
