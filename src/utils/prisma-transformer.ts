import { readFileSync, writeFileSync } from 'fs';
import pluralize from 'pluralize';
import {
	isSnakeCase,
	isCamelCase,
	snakeToCamel,
	camelToSnake,
	snakeToPascal,
	isPascalCase,
	toPascalCase,
	toSnakeCase,
	isJoinTable,
	splitNameParts,
} from './name-converter';

/**
 * Парсит поле модели Prisma и определяет его имя и наличие @map
 */
interface ParsedField {
	name: string;
	hasMap: boolean;
	mapValue: string | null;
	line: string;
	lineIndex: number;
	fullLine: string;
	fieldType: string; // Тип поля (может быть имя модели)
}

/**
 * Парсит строку поля модели Prisma
 * Поддерживает многострочные определения с атрибутами
 */
function parseField(
	lines: string[],
	lineIndex: number,
	isInsideModel: boolean
): ParsedField | null {
	if (!isInsideModel) {
		return null;
	}

	const line = lines[lineIndex];
	const trimmed = line.trim();

	// Пропускаем комментарии и пустые строки
	if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('///')) {
		return null;
	}

	// Пропускаем начало модели, блоки, индексы и т.д.
	// Важно: проверяем только определение типа (type MyType {), чтобы не пропустить поля
	// с такими же именами (например, поле "type")
	// Обрабатываем только внутри model блоков, поэтому enum не учитываем
	if (
		trimmed.startsWith('model ') ||
		trimmed.startsWith('enum ') ||
		/^type\s+\w+\s*\{/.test(trimmed) || // определение типа типа: type MyType {
		trimmed.startsWith('@@') || // атрибуты модели (например, @@map, @@index)
		trimmed === '{' ||
		trimmed === '}'
	) {
		return null;
	}

	// Ищем определение поля: имя тип [атрибуты]
	// Пример: field_name String @id @default(uuid())
	// Пример: fieldName String? @map("field_name")
	// Пример: type BigInt @default(2)
	// Пример: user users @relation(...) - отношение к модели
	// Пример: usersPosts users_posts[] - массив отношений
	// Регулярное выражение: имя поля, пробелы, тип (начинается с заглавной ИЛИ слово + []), остальное (атрибуты)
	// Тип может быть: String, String?, BigInt, Json?, DateTime, ModelName, ModelName[] и т.д.
	const fieldMatch = trimmed.match(/^(\w+)\s+(\w+(?:\?|\[\])?)(\s+.*)?$/);
	if (!fieldMatch) {
		return null;
	}

	const fieldName = fieldMatch[1];
	const fieldType = fieldMatch[2];
	const attributes = (fieldMatch[3] || '').trim();

	// Ищем @map в атрибутах (может быть в этой или следующей строке)
	let hasMap = false;
	let mapValue: string | null = null;

	// Проверяем текущую строку
	const mapMatch = attributes.match(/@map\(["']([^"']+)["']\)/);
	if (mapMatch) {
		hasMap = true;
		mapValue = mapMatch[1];
	} else {
		// Проверяем следующую строку (атрибуты могут быть на новой строке)
		if (lineIndex + 1 < lines.length) {
			const nextLine = lines[lineIndex + 1].trim();
			const nextMapMatch = nextLine.match(/@map\(["']([^"']+)["']\)/);
			if (nextMapMatch) {
				hasMap = true;
				mapValue = nextMapMatch[1];
			}
		}
	}

	return {
		name: fieldName,
		hasMap,
		mapValue,
		line: trimmed,
		lineIndex,
		fullLine: line,
		fieldType: fieldType, // Добавляем тип поля
	};
}

/**
 * Обновляет ссылки на модели в типе поля
 */
function updateModelReferences(fieldType: string): string {
	// Проверяем, является ли тип массивом (ModelName[])
	const isArray = fieldType.endsWith('[]');
	// Проверяем, является ли тип опциональным (ModelName?)
	const isOptional = !isArray && fieldType.endsWith('?');
	
	// Извлекаем базовый тип без [] и ?
	let baseType = fieldType;
	if (isArray) {
		baseType = fieldType.slice(0, -2);
	} else if (isOptional) {
		baseType = fieldType.slice(0, -1);
	}

	// Проверяем, нужно ли обновить ссылку на модель
	if (modelNameMapping.has(baseType)) {
		const newModelName = modelNameMapping.get(baseType)!;
		if (isArray) {
			return `${newModelName}[]`;
		} else if (isOptional) {
			return `${newModelName}?`;
		} else {
			return newModelName;
		}
	}

	return fieldType;
}

/**
 * Проверяет, является ли тип поля отношением (ссылкой на модель)
 */
function isRelationField(fieldType: string): boolean {
	const standardTypes = ['String', 'Int', 'Float', 'Boolean', 'DateTime', 'Json', 'Bytes', 'Decimal', 'BigInt', 'String?', 'Int?', 'Float?', 'Boolean?', 'DateTime?', 'Json?', 'Bytes?', 'Decimal?', 'BigInt?'];
	// Убираем [] и ? для проверки
	const baseType = fieldType.replace(/[\[\]?]/g, '');
	return !standardTypes.includes(baseType);
}

/**
 * Трансформирует строку поля согласно правилам
 * Возвращает объект с новой строкой и информацией о следующей строке (если нужно)
 */
function transformField(
	parsed: ParsedField,
	lines: string[],
	updateModelRefs: boolean = false,
	fieldMapping?: Map<string, string> // Опциональный маппинг для сохранения переименований полей
): { line: string; nextLineMapValue?: string } {
	let newName = parsed.name;
	let newMapValue: string | null = null;
	let needsMap = false;
	let needsRename = false;

	// Проверяем, является ли это полем отношения
	const isRelation = isRelationField(parsed.fieldType);

	// Если поле в snake_case - конвертируем в camelCase и добавляем @map
	// НО только если это НЕ поле отношения И если еще нет @map
	if (isSnakeCase(parsed.name) && !isRelation) {
		newName = snakeToCamel(parsed.name);
		needsRename = true;
		// Если уже есть @map - сохраняем его, не перезаписываем
		if (parsed.hasMap) {
			needsMap = false; // Не меняем существующий @map
		} else {
			newMapValue = parsed.name; // Оригинальное имя в snake_case для @map
			needsMap = true;
		}
	}
	// Если поле в snake_case, но это отношение - только переименовываем
	else if (isSnakeCase(parsed.name) && isRelation) {
		newName = snakeToCamel(parsed.name);
		needsRename = true;
		needsMap = false; // Для отношений не добавляем @map
	}
	// Если поле в camelCase, но нет @map - добавляем @map в snake_case
	// НО только если это НЕ поле отношения
	else if (isCamelCase(parsed.name) && !parsed.hasMap && !isRelation) {
		newName = parsed.name;
		newMapValue = camelToSnake(parsed.name);
		needsMap = true;
	}
	// Если поле отношения в camelCase без @map - не добавляем @map
	// Но во втором проходе нужно будет обновить ссылки на модели
	else if (isCamelCase(parsed.name) && !parsed.hasMap && isRelation) {
		newName = parsed.name;
		needsMap = false;
		needsRename = false;
		// Продолжаем обработку, чтобы обновить ссылки на модели во втором проходе
	}
	// Если поле в camelCase и уже есть @map - сохраняем его как есть
	else if (isCamelCase(parsed.name) && parsed.hasMap) {
		// Для полей отношений не должно быть @map - удаляем его
		if (isRelation) {
			newName = parsed.name;
			needsMap = false;
			needsRename = false;
			// Нужно удалить @map, но это будет обработано ниже
		} else {
			// Для обычных полей сохраняем существующий @map как есть
			// Не перезаписываем его, даже если он отличается от ожидаемого
			newName = parsed.name;
			needsMap = false;
			needsRename = false;
		}
	}
	// Если тип поля - это имя модели (не стандартный тип Prisma)
	// В первом проходе просто продолжаем обработку (обновим во втором проходе)
	else {
		// Для нестандартных типов просто продолжаем
		// Обновление ссылок на модели произойдет во втором проходе (в блоке выше)
		// Здесь ничего не делаем, просто продолжаем
	}

	// Формируем новую строку
	const indent = parsed.fullLine.match(/^(\s*)/)?.[1] || '';
	let resultLine = parsed.line;
	let wasModified = false;

	// Обновляем ссылки на модели только во втором проходе
	// ВАЖНО: это должно выполняться для ВСЕХ полей во втором проходе, включая поля-отношения
	// в camelCase без @map, которые были обработаны в предыдущих блоках
	if (updateModelRefs) {
		// Всегда обновляем ссылки на модели в типе поля (даже если поле не требует трансформации)
		const updatedFieldType = updateModelReferences(parsed.fieldType);
		if (updatedFieldType !== parsed.fieldType) {
			// Заменяем тип поля, если он изменился
			// Экранируем специальные символы для регулярного выражения
			const escapedFieldType = parsed.fieldType.replace(/[\[\]()?.\\]/g, (char) => {
				// Экранируем специальные символы
				if (char === '\\') return '\\\\';
				return '\\' + char;
			});
			
			// Используем регулярное выражение для замены типа поля
			// Ищем паттерн: имя_поля пробелы тип_поля (пробел|конец строки|@)
			// Используем positive lookahead, чтобы не захватывать символы после типа
			const typePattern = new RegExp(`(${parsed.name}\\s+)${escapedFieldType}(?=\\s|$|@)`);
			
			if (typePattern.test(resultLine)) {
				resultLine = resultLine.replace(
					typePattern,
					`$1${updatedFieldType}`
				);
				wasModified = true;
			}
		}

		// Всегда обновляем ссылки на модели в атрибутах @relation
		// Ищем все @relation(fields: [...], references: [modelName.id]) и обновляем modelName
		const beforeRelation = resultLine;
		resultLine = resultLine.replace(
			/@relation\([^)]*references:\s*\[([^\]]+)\]/g,
			(match, refs) => {
				// refs может быть "modelName.id" или "modelName.id, ..."
				const parts = refs.split(',').map((part: string) => part.trim());
				const updatedParts = parts.map((part: string) => {
					const [modelName, ...rest] = part.split('.');
					if (modelNameMapping.has(modelName)) {
						return `${modelNameMapping.get(modelName)}.${rest.join('.')}`;
					}
					return part;
				});
				return match.replace(refs, updatedParts.join(', '));
			}
		);
		if (resultLine !== beforeRelation) {
			wasModified = true;
		}
		
		// Добавляем пробел перед @relation если его нет
		const beforeRelationSpace = resultLine;
		resultLine = resultLine.replace(/(\w)\s*@relation/g, '$1 @relation');
		if (resultLine !== beforeRelationSpace) {
			wasModified = true;
		}
	}

	// Если ничего не нужно менять и ссылки на модели не обновлялись, возвращаем исходную строку
	// НО только если это не второй проход (где нужно обновить ссылки на модели)
	// Во втором проходе всегда проверяем ссылки на модели, даже если поле не требует трансформации
	if (!needsMap && !needsRename && !wasModified && !updateModelRefs) {
		return { line: parsed.fullLine };
	}
	
	// Если это второй проход, но wasModified уже true из-за обновления ссылок, 
	// проверяем, нужно ли еще что-то менять (например, добавить пробел перед @relation)
	if (updateModelRefs && wasModified && !needsMap && !needsRename) {
		// Добавляем пробел перед @relation если его нет
		resultLine = resultLine.replace(/(\w)\s*@relation/g, '$1 @relation');
		return { line: indent + resultLine.trimStart() };
	}

	// Заменяем имя поля если нужно
	if (needsRename) {
		// Сохраняем маппинг старого имени поля на новое (будет использовано во втором проходе)
		if (fieldMapping) {
			fieldMapping.set(parsed.name, newName);
		}

		// Заменяем только первое вхождение (имя поля в начале строки)
		resultLine = resultLine.replace(
			new RegExp(`^${parsed.name}\\s+`, 'g'),
			`${newName} `
		);
	}

	// Проверяем, есть ли @map на следующей строке
	// Только для обычных полей (не отношений)
	const nextLineIndex = parsed.lineIndex + 1;
	let mapOnNextLine = false;
	if (nextLineIndex < lines.length && newMapValue && !isRelation) {
		const nextLine = lines[nextLineIndex].trim();
		if (nextLine.match(/@map\(["'][^"']+["']\)/)) {
			mapOnNextLine = true;
		}
	}

	// Обрабатываем @map
	// Для полей отношений удаляем @map, если он есть
	if (isRelation && parsed.hasMap) {
		// Удаляем @map из строки
		resultLine = resultLine.replace(/\s*@map\(["'][^"']+["']\)/g, '');
		wasModified = true;
	}
	// Для обычных полей обрабатываем @map как обычно
	else if (needsMap && newMapValue && !isRelation) {
		// Проверяем, правильный ли уже есть @map
		if (parsed.hasMap && parsed.mapValue === newMapValue) {
			// @map уже правильный, ничего не делаем
			needsMap = false;
		} else if (parsed.hasMap) {
			// @map есть, но неправильный - заменяем только первый (который относится к этому полю)
			// Находим позицию первого @map
			const mapIndex = resultLine.search(/@map\(["'][^"']+["']\)/);
			if (mapIndex !== -1) {
				const before = resultLine.substring(0, mapIndex);
				const after = resultLine.substring(mapIndex).replace(
					/@map\(["'][^"']+["']\)/,
					`@map("${newMapValue}")`
				);
				resultLine = before + after;
			}
		} else if (!mapOnNextLine) {
			// Добавляем новый @map в текущую строку
			// Сохраняем комментарий если есть
			const commentMatch = resultLine.match(/\s*(\/\/.*)$/);
			const comment = commentMatch ? commentMatch[1] : '';
			const lineWithoutComment = resultLine.replace(/\s*\/\/.*$/, '').trimEnd().replace(/\s+$/, '');

			// Добавляем @map после атрибутов, перед комментарием
			// Если уже есть другие атрибуты, добавляем пробел перед @map
			resultLine = lineWithoutComment + (lineWithoutComment ? ' ' : '') + `@map("${newMapValue}")` + comment;
		}
		// Если @map на следующей строке, не добавляем здесь
	}

	// Восстанавливаем отступ
	const result: { line: string; nextLineMapValue?: string } = {
		line: indent + resultLine.trimStart(),
	};

	// Если @map был на следующей строке, возвращаем значение для замены
	if (mapOnNextLine && newMapValue) {
		result.nextLineMapValue = newMapValue;
	}

	return result;
}

/**
 * Информация о текущей модели
 */
interface ModelInfo {
	name: string; // Оригинальное имя
	newName: string | null; // Новое имя (если нужно трансформировать)
	needsMap: boolean; // Нужен ли @@map для таблицы
	mapValue: string; // Значение для @@map
	startLineIndex: number; // Индекс строки начала модели
	closeBraceIndex: number | null; // Индекс строки с закрывающей скобкой
	fieldMapping?: Map<string, string>; // Маппинг полей (старое имя -> новое имя)
}

/**
 * Маппинг старых имен моделей на новые
 */
const modelNameMapping: Map<string, string> = new Map();

/**
 * Маппинг информации о моделях (имя модели -> ModelInfo с маппингом полей)
 */
const modelsInfo: Map<string, ModelInfo> = new Map();

/**
 * Трансформирует содержимое Prisma файла
 * @param filePath - путь к файлу
 * @param transformModelNames - нужно ли трансформировать имена моделей в PascalCase
 */
export function transformPrismaFile(filePath: string, transformModelNames: boolean = false): boolean {
	try {
		// Очищаем маппинг для нового файла
		modelNameMapping.clear();
		modelsInfo.clear();

		const content = readFileSync(filePath, 'utf-8');
		let modified = false;

		// ПЕРВЫЙ ПРОХОД: Переименовываем модели и добавляем @@map
		const lines = content.split('\n');
		let modelDepth = 0;
		let currentModel: ModelInfo | null = null;
		let isInsideModel = false;

		const firstPassLines: string[] = [];
		let nextLineMapValue: string | null = null;
		let nextLineMapIndex: number | null = null; // Индекс поля, к которому относится @map на следующей строке
		let currentModelStartIndex: number = -1; // Индекс начала текущей модели

		for (let index = 0; index < lines.length; index++) {
			// Если нужно заменить @map на текущей строке
			if (nextLineMapValue !== null && nextLineMapIndex !== null) {
				const line = lines[index];
				const trimmed = line.trim();
				const indent = line.match(/^(\s*)/)?.[1] || '';

				// Проверяем, что эта строка действительно содержит @map для предыдущего поля
				// (не является новым определением поля)
				// Определение поля начинается с имени (слово) и типа (заглавная буква)
				const isFieldDefinition = /^\w+\s+[A-Z]/.test(trimmed);

				if (!isFieldDefinition && trimmed.match(/@map\(["'][^"']+["']\)/)) {
					// Это не определение нового поля и содержит @map - это атрибут предыдущего поля
					const newLine = trimmed.replace(
						/@map\(["'][^"']+["']\)/,
						`@map("${nextLineMapValue}")`
					);
					firstPassLines.push(indent + newLine);
					modified = true;
					nextLineMapValue = null;
					nextLineMapIndex = null;
					continue;
				} else if (isFieldDefinition) {
					// Это новое определение поля, сбрасываем значение
					nextLineMapValue = null;
					nextLineMapIndex = null;
				} else {
					// Это не определение поля и не содержит @map, просто копируем
					firstPassLines.push(line);
					continue;
				}
			}

			const line = lines[index];
			const trimmed = line.trim();

			// Отслеживаем вложенность моделей через скобки
			const openBraces = (line.match(/{/g) || []).length;
			const closeBraces = (line.match(/}/g) || []).length;

			// Сбрасываем состояние, если встретили enum
			if (trimmed.startsWith('enum ')) {
				isInsideModel = false;
				currentModel = null;
			}

			// Проверяем начало модели (только model, не enum)
			const modelMatch = trimmed.match(/^model\s+(\w+)/);
			if (modelMatch) {
				const modelName = modelMatch[1];
				isInsideModel = true;
				currentModelStartIndex = index;

				// Проверяем, нужно ли трансформировать имя модели
				if (transformModelNames) {
					// Нормализуем имя модели для проверки множественного числа
					// Приводим к нижнему регистру и snake_case для проверки
					const normalizedForPlural = toSnakeCase(modelName).toLowerCase();
					const isJoin = isJoinTable(modelName);

					let newModelName: string;
					let mapValue: string;
					let needsRename = false;

					if (isJoin) {
						// Это связующая таблица "многие ко многим"
						// Нужно каждое существительное привести к единственному числу для имени модели
						// Но в @@map оставляем оригинальное название
						const parts = splitNameParts(modelName);
						const singularParts = parts.map(part => pluralize.singular(part.toLowerCase()));

						// Имя модели: PascalCase с единственным числом
						newModelName = singularParts.map(part =>
							part.charAt(0).toUpperCase() + part.slice(1)
						).join('');

						// @@map: оригинальное название модели
						mapValue = modelName;

						needsRename = true;
					} else {
						// Обычная таблица (не связующая)
						const isPlural = pluralize.isPlural(normalizedForPlural);

						if (isPlural) {
							// Если модель во множественном числе:
							// - В имени модели используем единственное число в PascalCase
							// - В @@map оставляем оригинальное название модели
							const singular = pluralize.singular(normalizedForPlural);
							newModelName = toPascalCase(singular);
							mapValue = modelName; // Оригинальное имя модели для @@map
							needsRename = true;
						} else {
							// Модель не во множественном числе или уже в единственном
							if (!isPascalCase(modelName)) {
								// Если не PascalCase - трансформируем в PascalCase
								newModelName = toPascalCase(modelName);
								mapValue = modelName; // Оригинальное имя модели для @@map
								needsRename = true;
							} else {
								// Модель уже в PascalCase
								// Проверяем, нужно ли конвертировать в единственное число
								// (если модель во множественном числе, но проверка выше не сработала из-за регистра)
								const pascalLower = modelName.charAt(0).toLowerCase() + modelName.slice(1);
								const pascalSnake = toSnakeCase(pascalLower).toLowerCase();
								if (pluralize.isPlural(pascalSnake)) {
									// Модель во множественном числе (например, "Users")
									const singular = pluralize.singular(pascalSnake);
									newModelName = toPascalCase(singular);
									mapValue = modelName; // Оригинальное имя модели для @@map
									needsRename = true;
								} else {
									// Модель в единственном числе, имя не меняем
									newModelName = modelName;
									mapValue = modelName; // Оригинальное имя модели для @@map
									needsRename = false;
								}
							}
						}
					}

					// Создаем currentModel для добавления @@map
					currentModel = {
						name: modelName,
						newName: needsRename ? newModelName : null,
						needsMap: true,
						mapValue: mapValue,
						startLineIndex: index,
						closeBraceIndex: null,
						fieldMapping: new Map(), // Создаем маппинг полей для этой модели
					};
					// Сохраняем информацию о модели (используем новое имя, если модель переименована)
					modelsInfo.set(needsRename ? newModelName : modelName, currentModel);

					// Если нужно переименовать модель
					if (needsRename) {
						// Сохраняем маппинг старого имени на новое
						modelNameMapping.set(modelName, newModelName);

						const indent = line.match(/^(\s*)/)?.[1] || '';
						const newLine = line.replace(
							new RegExp(`model\\s+${modelName}`),
							`model ${newModelName}`
						);
						firstPassLines.push(newLine);
						modified = true;

						modelDepth += openBraces - closeBraces;
						continue;
					}
				} else {
					// Переименование моделей отключено, но всё равно создаем currentModel для сбора маппинга полей
					currentModel = {
						name: modelName,
						newName: null,
						needsMap: false,
						mapValue: '',
						startLineIndex: index,
						closeBraceIndex: null,
						fieldMapping: new Map(), // Создаем маппинг полей даже если модель не переименовывается
					};
					modelsInfo.set(modelName, currentModel);
				}
			}

			// Сохраняем состояние до обновления глубины
			const wasInsideModelBefore = isInsideModel && modelDepth > 0;
			const depthBeforeClose = modelDepth;

			// Обновляем глубину
			modelDepth += openBraces - closeBraces;

			// Проверяем, закрылась ли модель (depth был > 0, стал 0)
			if (wasInsideModelBefore && depthBeforeClose > 0 && modelDepth === 0 && closeBraces > 0 && currentModel) {
				// Нужно добавить @@map перед закрывающей скобкой
				const indent = line.match(/^(\s*)/)?.[1] || '';

				// Добавляем @@map перед закрывающей скобкой
				if (currentModel.needsMap) {
					// Проверяем, есть ли уже @@map в модели
					// Проверяем как в исходных строках, так и в уже трансформированных
					let hasTableMap = false;

					// Проверяем исходные строки модели
					for (let i = currentModel.startLineIndex; i < index; i++) {
						if (lines[i].trim().match(/^@@map\(/)) {
							hasTableMap = true;
							break;
						}
					}

					// Если не нашли в исходных, проверяем трансформированные строки
					if (!hasTableMap) {
						for (let i = firstPassLines.length - 1; i >= 0; i--) {
							if (firstPassLines[i].trim().match(/^@@map\(/)) {
								hasTableMap = true;
								break;
							}
							// Если дошли до начала модели, прекращаем поиск
							if (firstPassLines[i].trim().match(/^model\s+/)) {
								break;
							}
						}
					}

					if (!hasTableMap) {
						// Добавляем @@map перед закрывающей скобкой
						const mapLine = `${indent}@@map("${currentModel.mapValue}")`;
						firstPassLines.push(mapLine);
						firstPassLines.push(line);
						modified = true;
						currentModel = null;
						isInsideModel = false;
						continue;
					}
				}
				currentModel = null;
				isInsideModel = false;
			}

			if (modelDepth === 0 && closeBraces > 0) {
				isInsideModel = false;
				currentModelStartIndex = -1;
			}

			// Обрабатываем только поля внутри блоков model (не enum)
			// Проверяем, что мы внутри модели ПЕРЕД обработкой этой строки
			const parsed = parseField(lines, index, wasInsideModelBefore);

			if (!parsed) {
				firstPassLines.push(line);
				continue;
			}

			// В первом проходе НЕ обновляем ссылки на модели, только трансформируем поля
			// Ссылки обновим во втором проходе
			// Передаем маппинг полей текущей модели для сохранения переименований
			const currentFieldMapping = currentModel?.fieldMapping;
			const transformed = transformField(parsed, lines, false, currentFieldMapping);

			if (transformed.line !== line) {
				modified = true;
			}

			// Если нужно заменить @map на следующей строке
			if (transformed.nextLineMapValue) {
				nextLineMapValue = transformed.nextLineMapValue;
				nextLineMapIndex = index; // Сохраняем индекс текущего поля
			}

			firstPassLines.push(transformed.line);
		}

		// ВТОРОЙ ПРОХОД: Обновляем ссылки на переименованные модели и поля
		const secondPassLines: string[] = [];
		let secondPassModelDepth = 0;
		let secondPassIsInsideModel = false;
		let secondPassCurrentModelStartIndex: number = -1;
		let secondPassCurrentModelFieldMapping: Map<string, string> = new Map();

		for (let index = 0; index < firstPassLines.length; index++) {
			const line = firstPassLines[index];
			const trimmed = line.trim();

			// Отслеживаем вложенность моделей через скобки
			const openBraces = (line.match(/{/g) || []).length;
			const closeBraces = (line.match(/}/g) || []).length;

			// Проверяем начало модели
			const modelMatch = trimmed.match(/^model\s+(\w+)/);
			if (modelMatch) {
				const modelNameInSecondPass = modelMatch[1];
				secondPassIsInsideModel = true;
				secondPassCurrentModelStartIndex = index;
				// Загружаем маппинг полей для этой модели
				const modelInfo = modelsInfo.get(modelNameInSecondPass);
				if (modelInfo && modelInfo.fieldMapping) {
					secondPassCurrentModelFieldMapping = modelInfo.fieldMapping;
				} else {
					secondPassCurrentModelFieldMapping = new Map();
				}
			}

			// Сохраняем состояние до обновления
			const wasInsideModelBefore = secondPassIsInsideModel && secondPassModelDepth > 0;
			secondPassModelDepth += openBraces - closeBraces;

			if (secondPassModelDepth === 0 && closeBraces > 0) {
				secondPassIsInsideModel = false;
				secondPassCurrentModelStartIndex = -1;
				secondPassCurrentModelFieldMapping = new Map();
			}

			let resultLine = line;

			// Обновляем ссылки на поля в @@id([...]) используя маппинг текущей модели
			if (trimmed.startsWith('@@id') && secondPassCurrentModelFieldMapping.size > 0) {
				resultLine = resultLine.replace(
					/@@id\(\[([^\]]+)\]/g,
					(match, fieldList) => {
						const fieldNames = fieldList.split(',').map((field: string) => field.trim());
						const updatedFields = fieldNames.map((fieldName: string) => {
							if (secondPassCurrentModelFieldMapping.has(fieldName)) {
								return secondPassCurrentModelFieldMapping.get(fieldName);
							}
							return fieldName;
						});
						return match.replace(fieldList, updatedFields.join(', '));
					}
				);
				if (resultLine !== line) {
					modified = true;
				}
			}

			// Обновляем ссылки на поля в @@unique([...]) используя маппинг текущей модели
			if (trimmed.startsWith('@@unique') && secondPassCurrentModelFieldMapping.size > 0) {
				resultLine = resultLine.replace(
					/@@unique\(\[([^\]]+)\]/g,
					(match, fieldList) => {
						const fieldNames = fieldList.split(',').map((field: string) => field.trim());
						const updatedFields = fieldNames.map((fieldName: string) => {
							if (secondPassCurrentModelFieldMapping.has(fieldName)) {
								return secondPassCurrentModelFieldMapping.get(fieldName);
							}
							return fieldName;
						});
						return match.replace(fieldList, updatedFields.join(', '));
					}
				);
				if (resultLine !== line) {
					modified = true;
				}
			}

			// Обновляем ссылки на поля в @@index([...]) используя маппинг текущей модели
			if (trimmed.startsWith('@@index') && secondPassCurrentModelFieldMapping.size > 0) {
				resultLine = resultLine.replace(
					/@@index\(\[([^\]]+)\]/g,
					(match, fieldList) => {
						const fieldNames = fieldList.split(',').map((field: string) => field.trim());
						const updatedFields = fieldNames.map((fieldName: string) => {
							if (secondPassCurrentModelFieldMapping.has(fieldName)) {
								return secondPassCurrentModelFieldMapping.get(fieldName);
							}
							return fieldName;
						});
						return match.replace(fieldList, updatedFields.join(', '));
					}
				);
				if (resultLine !== line) {
					modified = true;
				}
			}

			// Обрабатываем только поля внутри моделей
			const parsed = parseField(firstPassLines, index, wasInsideModelBefore);

			if (!parsed) {
				secondPassLines.push(resultLine);
				continue;
			}

			// Во втором проходе обновляем ссылки на модели
			const transformed = transformField(parsed, firstPassLines, true);
			let finalLine = transformed.line;
			
			// Исправляем форматирование: добавляем пробел перед @relation если его нет
			finalLine = finalLine.replace(/(\w)\s*@relation/g, '$1 @relation');
			
			// Обновляем ссылки на поля в @relation(fields: [...]) и @@id([...]) используя маппинг текущей модели
			if (secondPassCurrentModelFieldMapping.size > 0) {
				// Обновляем в @relation(fields: [...])
				finalLine = finalLine.replace(
					/@relation\([^)]*fields:\s*\[([^\]]+)\]/g,
					(match, fields) => {
						const fieldNames = fields.split(',').map((field: string) => field.trim());
						const updatedFields = fieldNames.map((fieldName: string) => {
							if (secondPassCurrentModelFieldMapping.has(fieldName)) {
								return secondPassCurrentModelFieldMapping.get(fieldName);
							}
							return fieldName;
						});
						return match.replace(fields, updatedFields.join(', '));
					}
				);
			}

			if (finalLine !== line) {
				modified = true;
			}

			secondPassLines.push(finalLine);
		}

		if (modified) {
			writeFileSync(filePath, secondPassLines.join('\n'), 'utf-8');
			return true;
		}

		return false;
	} catch (error) {
		console.error(`Ошибка при обработке файла ${filePath}:`, error);
		return false;
	}
}

