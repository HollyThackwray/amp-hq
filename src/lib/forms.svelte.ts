import { enhance as kitEnhance } from '$app/forms';
import type { ActionResult, SubmitFunction } from '@sveltejs/kit';

export const session = $state({ expired: false });

/**
 * When the browser's sign-in to a private Box runs out, Amp's gate answers form posts with a plain
 * "Machine access denied" instead of the app's JSON, so SvelteKit fails to parse it.
 */
export function signInExpired(result: ActionResult): boolean {
	return result.type === 'error' && result.error instanceof SyntaxError;
}

export function expire() {
	session.expired = true;
	for (const dialog of document.querySelectorAll('dialog[open]')) (dialog as HTMLDialogElement).close();
	scrollTo({ top: 0 });
}

/** SvelteKit's `enhance`, but a run-out sign-in shows a notice instead of the error page. */
export function enhance(form: HTMLFormElement, submit: SubmitFunction = () => {}) {
	return kitEnhance(form, async (input) => {
		const after = await submit(input);
		return async (options) => {
			if (signInExpired(options.result)) return expire();
			if (after) return after(options);
			return options.update();
		};
	});
}
