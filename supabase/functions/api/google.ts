// Gemini text generation for the Create studio (API key kept in the locked app_settings row "gemini").
export function geminiGenerate(apiKey: string, model: string, prompt: string) {
  return fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.8 } }) });
}
