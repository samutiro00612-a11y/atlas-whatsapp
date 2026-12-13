import { routeText, verifiedFreeProvider, type ProviderId } from "./ai-providers";
import { trackedRequest, withGeminiFallback } from "./ai-policy";
import {
  FunctionCallingConfigMode,
  GoogleGenAI,
  type Content,
  type FunctionDeclaration,
  type GenerateContentResponse,
  type Part,
  type Tool
} from "@google/genai";
import { compactText } from "./utils";
import type { GeminiToolCall, GeminiToolDeclaration } from "./types";

export type GeminiTextPart =
  | {
      text: string;
    }
  | {
      inline_data: {
        mime_type: string;
        data: string;
      };
    };

export type GeminiFunctionResponsePart = {
  functionResponse: {
    id?: string;
    name: string;
    response: Record<string, unknown>;
  };
};

export type GeminiFunctionCallPart = {
  functionCall: {
    id?: string;
    name: string;
    args: Record<string, unknown>;
  };
};

type GeminiPart = GeminiTextPart;

export type GeminiConversationPart =
  | GeminiTextPart
  | GeminiFunctionResponsePart
  | GeminiFunctionCallPart;

export type GeminiConversationContent = {
  role: "user" | "model";
  parts: GeminiConversationPart[];
};

export type GeminiGenerateWithToolsResult = {
  text: string;
  toolCalls: GeminiToolCall[];
  modelParts: GeminiConversationPart[];
};

export type GeminiTtsSpeaker = {
  speaker: string;
  voiceName: string;
};

export type GeminiGenerateSpeechResult = {
  pcmData: Buffer;
  mimeType: string;
  sampleRateHz: number;
  model: string;
};

type GenerateRequest = {
  onlyProvider?: ProviderId;
  model: string;
  systemInstruction?: string;
  parts: GeminiPart[];
  temperature?: number;
  maxOutputTokens?: number;
};

type GenerateWithToolsRequest = {
  model: string;
  systemInstruction?: string;
  contents: GeminiConversationContent[];
  tools: GeminiToolDeclaration[];
  temperature?: number;
  maxOutputTokens?: number;
};

type GenerateSpeechRequest = {
  model: string;
  prompt: string;
  voiceName?: string;
  speakers?: GeminiTtsSpeaker[];
};

export class GeminiClient {
  private readonly client?: GoogleGenAI;

  constructor(private readonly apiKey: string) {
    if (apiKey) this.client = new GoogleGenAI({ apiKey, httpOptions: { timeout: 8_000, retryOptions: { attempts: 1 } } });
  }

  async generate({
    model,
    systemInstruction,
    parts,
    temperature = 0.4,
    maxOutputTokens = 256,
    onlyProvider
  }: GenerateRequest): Promise<string> {
    const runGemini = async (selected = model) => {
    if (!verifiedFreeProvider("Gemini")) throw new Error("Confirme o plano gratuito do Gemini no painel.");
    const response = await withGeminiFallback(this.apiKey, selected, (candidate) => this.client!.models.generateContent({
      model: candidate,
      contents: [
        {
          role: "user",
          parts: parts.map((part) => toSdkPart(part))
        }
      ],
      config: {
        temperature,
        maxOutputTokens,
        ...(systemInstruction
          ? {
              systemInstruction: toSystemInstruction(systemInstruction)
            }
          : {})
      }
    }));

    return extractTextFromResponse(response);
    };
    if (parts.some((part) => "inline_data" in part)) return runGemini();
    return routeText({ systemInstruction, text: parts.map((part) => "text" in part ? part.text : "").join("\n"), maxOutputTokens, temperature, onlyProvider }, runGemini);
  }

  async generateWithTools({
    model,
    systemInstruction,
    contents,
    tools,
    temperature = 0.4,
    maxOutputTokens = 220
  }: GenerateWithToolsRequest): Promise<GeminiGenerateWithToolsResult> {
    if (!verifiedFreeProvider("Gemini")) throw new Error("Confirme o plano gratuito do Gemini no painel.");
    const sdkTools: Tool[] =
      tools.length > 0
        ? [
            {
              functionDeclarations: tools.map((tool) => toSdkFunctionDeclaration(tool))
            }
          ]
        : [];

    const response = await withGeminiFallback(this.apiKey, model, (candidate) => this.client!.models.generateContent({
      model: candidate,
      contents: contents.map((content) => toSdkContent(content)),
      config: {
        temperature,
        maxOutputTokens,
        ...(systemInstruction
          ? {
              systemInstruction: toSystemInstruction(systemInstruction)
            }
          : {}),
        ...(sdkTools.length > 0
          ? {
              tools: sdkTools,
              toolConfig: {
                functionCallingConfig: {
                  mode: FunctionCallingConfigMode.AUTO
                }
              }
            }
          : {})
      }
    }));

    const text = extractTextFromResponse(response);

    const toolCalls: GeminiToolCall[] = (response.functionCalls ?? [])
      .map((call) => ({
        id: call.id,
        name: String(call.name ?? "").trim(),
        args: normalizeFunctionArgs(call.args)
      }))
      .filter((call) => call.name.length > 0);

    const modelParts = extractModelParts(response);

    return {
      text,
      toolCalls,
      modelParts
    };
  }

  async generateSpeech({
    model,
    prompt,
    voiceName,
    speakers
  }: GenerateSpeechRequest): Promise<GeminiGenerateSpeechResult> {
    if (!verifiedFreeProvider("Gemini")) throw new Error("Confirme o plano gratuito do Gemini no painel.");
    const textPrompt = compactText(prompt);
    if (!textPrompt) {
      throw new Error("TTS prompt is empty");
    }

    const cleanSpeakers = (speakers ?? [])
      .map((speaker) => ({
        speaker: compactText(speaker.speaker),
        voiceName: compactText(speaker.voiceName)
      }))
      .filter((speaker) => speaker.speaker.length > 0 && speaker.voiceName.length > 0)
      .slice(0, 2);

    const request = {
      model,
      contents: [{ role: "user", parts: [{ text: textPrompt }] }],
      config: {
        responseModalities: ["AUDIO"],
        speechConfig:
          cleanSpeakers.length >= 2
            ? {
                multiSpeakerVoiceConfig: {
                  speakerVoiceConfigs: cleanSpeakers.map((speaker) => ({
                    speaker: speaker.speaker,
                    voiceConfig: {
                      prebuiltVoiceConfig: {
                        voiceName: speaker.voiceName
                      }
                    }
                  }))
                }
              }
            : {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: compactText(voiceName || "Kore") || "Kore"
                  }
                }
              }
      }
    };

    if (model !== "gemini-3.1-flash-tts-preview") throw new Error("Modelo de voz fora da lista gratuita do Atlas.");
    const response = (await trackedRequest("Gemini", () => this.client!.models.generateContent(
      request as never
    ), { perMinute: 8, perDay: 100 })) as GenerateContentResponse;

    const audio = extractAudioInlineData(response);
    if (!audio?.data) {
      throw new Error("TTS response did not contain audio data");
    }

    const mimeType = audio.mimeType || "audio/pcm;rate=24000";
    const sampleRateHz = parsePcmSampleRate(mimeType);

    return {
      pcmData: Buffer.from(audio.data, "base64"),
      mimeType,
      sampleRateHz,
      model
    };
  }
}

function toSdkContent(content: GeminiConversationContent): Content {
  return {
    role: content.role,
    parts: content.parts.map((part) => toSdkPart(part))
  };
}

function toSdkPart(part: GeminiConversationPart): Part {
  if ("text" in part) {
    return {
      text: part.text
    };
  }

  if ("inline_data" in part) {
    return {
      inlineData: {
        mimeType: part.inline_data.mime_type,
        data: part.inline_data.data
      }
    };
  }

  if ("functionResponse" in part) {
    return {
      functionResponse: {
        id: part.functionResponse.id,
        name: part.functionResponse.name,
        response: normalizeFunctionResponse(part.functionResponse.response)
      }
    };
  }

  // GeminiFunctionCallPart — push real SDK function call back into history
  return {
    functionCall: {
      id: part.functionCall.id,
      name: part.functionCall.name,
      args: part.functionCall.args
    }
  };
}

function toSystemInstruction(systemInstruction: string): Part[] {
  return [{ text: systemInstruction }];
}

function toSdkFunctionDeclaration(tool: GeminiToolDeclaration): FunctionDeclaration {
  return {
    name: tool.name,
    description: tool.description,
    parametersJsonSchema: tool.parameters
  };
}

function extractModelParts(response: GenerateContentResponse): GeminiConversationPart[] {
  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const result: GeminiConversationPart[] = [];
  for (const part of parts) {
    if (part.functionCall?.name) {
      result.push({
        functionCall: {
          id: (part.functionCall as { id?: string }).id,
          name: String(part.functionCall.name),
          args: normalizeFunctionArgs(part.functionCall.args)
        }
      });
    } else if (typeof part.text === "string" && part.text.trim()) {
      result.push({ text: part.text });
    }
  }
  return result;
}

function normalizeFunctionResponse(response: Record<string, unknown>): Record<string, unknown> {
  if (response && typeof response === "object" && !Array.isArray(response)) {
    return response;
  }
  return { output: response };
}

function normalizeFunctionArgs(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // ignore malformed tool args and fall through
    }
  }
  return {};
}

function extractAudioInlineData(
  response: GenerateContentResponse
): { data?: string; mimeType?: string } | null {
  const candidates = response.candidates ?? [];
  for (const candidate of candidates) {
    const parts = candidate.content?.parts ?? [];
    for (const part of parts) {
      const direct = (part as { inlineData?: { data?: string; mimeType?: string } }).inlineData;
      if (direct?.data) {
        return {
          data: direct.data,
          mimeType: direct.mimeType
        };
      }

      const legacy = (part as { inline_data?: { data?: string; mime_type?: string } })
        .inline_data;
      if (legacy?.data) {
        return {
          data: legacy.data,
          mimeType: legacy.mime_type
        };
      }
    }
  }

  return null;
}

function parsePcmSampleRate(mimeType: string): number {
  const match = mimeType.match(/(?:rate|sample_rate|samplerate)=([0-9]{4,6})/i);
  if (!match) return 24_000;
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed) || parsed < 8_000 || parsed > 96_000) {
    return 24_000;
  }
  return parsed;
}

function extractTextFromResponse(response: GenerateContentResponse): string {
  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join(" ");
  return compactText(text);
}
