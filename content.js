/**
 * Page-level analyzer injected via chrome.scripting.executeScript when popup opens
 * or when user clicks "Re-scan page". Kept self-contained or imports extractor via dynamic import.
 */

(async () => {
	const { detectPageContext } = await import(chrome.runtime.getURL("lib/extractor.js"));
	return {
		detect(customSelectors = {}) {
			return detectPageContext(document, window.location.href, customSelectors);
		},
	};
})();
