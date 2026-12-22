import type { ClassificationAnswer } from '~/domain/answers';
import type { TextClassificationSchema } from '~/domain/task-schema';

import type { LabelingProps } from './index';
import { LabelChoices, useLabelChoices } from './label-choices';
import { TaskAnswer, TaskPanes, TaskSource } from './panes';

export function TextClassification({
  schema,
  data,
  value,
  onChange,
  readOnly,
}: LabelingProps<TextClassificationSchema, ClassificationAnswer>) {
  const text = String(data[schema.textField] ?? '');
  const { selected, toggle, inUse } = useLabelChoices({ schema, value, onChange, readOnly });
  return (
    <TaskPanes {...inUse}>
      <TaskSource label="Text">
        <p className="task-text text-base">{text}</p>
      </TaskSource>
      <TaskAnswer>
        <LabelChoices schema={schema} selected={selected} toggle={toggle} readOnly={readOnly} />
      </TaskAnswer>
    </TaskPanes>
  );
}
