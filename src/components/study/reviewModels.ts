import { AVAILABLE_MODELS } from '@home-teacher/common/constants/grading'
import { REVIEW_MODEL_IDS } from '../../../shared/reviewProtocol'

// Keep the first option's model ID visible, as in the original default option.
export const reviewModels = REVIEW_MODEL_IDS.map((id, index) => ({
  id,
  name: index === 0 ? id : AVAILABLE_MODELS.find(model => model.id === id)?.name ?? id,
}))
