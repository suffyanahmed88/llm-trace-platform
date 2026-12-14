import { JUDGE_SCALE } from '@llm-trace/contracts';
import { FAKE_JUDGE_MODEL } from '../../config/config.js';
import { type JudgeProvider, type JudgeRequest, type JudgeResponse } from './provider.js';
import { type JudgeMaterial } from './prompt.js';

/**
 * Stands in for a language model, so that everything around the judge works without a key or cost.
 * It compares the words of the candidate output with those of the expected output. That is
 * deterministic and says little about quality, so its scores are labelled as fake everywhere.
 */
export class FakeJudgeProvider implements JudgeProvider {
  readonly name = 'fake';
  readonly model = FAKE_JUDGE_MODEL;
  readonly isFree = true;

  complete({ user }: JudgeRequest): Promise<JudgeResponse> {
    const material = JSON.parse(user) as JudgeMaterial;
    const wanted = words(material.expected_output ?? material.task_input);
    const found = words(material.candidate_output);
    const shared = [...wanted].filter((word) => found.has(word)).length;
    const overlap = wanted.size === 0 ? 0 : shared / wanted.size;
    const score = JUDGE_SCALE.min + Math.round(overlap * (JUDGE_SCALE.max - JUDGE_SCALE.min));
    const reason = `Fake judge: ${shared} of ${wanted.size} expected words are present.`;
    // No tokens, because no model was called.
    return Promise.resolve({
      text: JSON.stringify({ reason, score }),
      inputTokens: 0,
      outputTokens: 0,
    });
  }
}

const words = (value: unknown): Set<string> =>
  new Set(
    JSON.stringify(value)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu),
  );
