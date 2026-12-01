export function areExperimentalFeaturesEnabled(): boolean {
	return process.env.OPENZEN_EXPERIMENTAL === "1";
}
