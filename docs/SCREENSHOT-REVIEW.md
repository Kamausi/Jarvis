# Review a changing screenshot or document

In **Operations → Device**, select a PNG, JPEG or WebP, or use the existing **Capture screen** action in a browser that supports screen sharing. The picker also works when the browser cannot share its screen. You can enter the question you want to investigate.

JARVIS records when you selected the observation, its source and its working dimensions. Selection replaces the previous observation. Images are capped at 16 MiB and 20 megapixels and normalized to at most 1,920 pixels per side. For consecutive frames with the same working dimensions, JARVIS calculates the fraction of grayscale pixels whose brightness changed by at least 16 out of 255. This reports visual change. Understanding which application action caused it still requires interpretation.

**Read text on JARVIS host** explicitly sends the selected grayscale pixels to the same authenticated Node host as the dashboard. The host needs the `tesseract` executable and English language data. It sends the frame through the recognizer's standard input and returns the text with its frame revision. The handler writes neither an image file nor a note to the vault. The browser gives each selected frame and each change of question a new revision. An OCR result arriving for an earlier revision is discarded.

**Review in Chat** prepares an editable draft with the source and observation time. You decide whether to send it to the configured inference backend. A chat draft can contain up to 4,000 characters. **Clear frame** releases the tab's current selection and text. The existing screen-sharing action also downloads its screenshot. Image selection from the picker keeps its preview in the tab.

The EgoUseBench paper studies ongoing first-person context. This release applies its changing-observation principle to individually selected frames and local English OCR. Continuous video interpretation, document layout reconstruction, and control of other apps are separate capabilities. [EgoUseBench](https://arxiv.org/abs/2611.34466)
