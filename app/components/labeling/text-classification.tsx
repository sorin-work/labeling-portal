import type { ClassificationAnswer } from '~/domain/answers';
import type { TextClassificationSchema } from '~/domain/task-schema';

import type { LabelingProps } from './index';
import { ClassificationPanes } from './label-choices';
import { TaskSource } from './panes';

export function TextClassification({
  schema,
  data,
  value,
  onChange,
  readOnly,
}: LabelingProps<TextClassificationSchema, ClassificationAnswer>) {
  const text = String(data[schema.textField] ?? '');
  return (
    <ClassificationPanes schema={schema} value={value} onChange={onChange} readOnly={readOnly}>
      <TaskSource label="Text">
        <p className="task-text text-base">{text}</p>
      </TaskSource>
    </ClassificationPanes>
  );
}
