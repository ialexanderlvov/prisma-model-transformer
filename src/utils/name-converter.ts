/**
 * Конвертирует snake_case в camelCase
 */
export function snakeToCamel(str: string): string {
	return str.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
}

/**
 * Конвертирует camelCase в snake_case
 */
export function camelToSnake(str: string): string {
	return str.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

/**
 * Конвертирует snake_case в PascalCase
 */
export function snakeToPascal(str: string): string {
	return str
		.split('_')
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
		.join('');
}

/**
 * Проверяет, является ли строка PascalCase
 */
export function isPascalCase(str: string): boolean {
	return /^[A-Z][a-zA-Z0-9]*$/.test(str) && !str.includes('_') && !str.includes('-');
}

/**
 * Нормализует любое имя (camelCase, snake_case, kebab-case и т.д.) в snake_case
 */
export function toSnakeCase(str: string): string {
	// Если уже snake_case, возвращаем как есть
	if (isSnakeCase(str)) {
		return str;
	}

	// Заменяем дефисы и подчеркивания на разделители
	let normalized = str
		.replace(/-/g, '_') // kebab-case → snake_case
		.replace(/([a-z])([A-Z])/g, '$1_$2') // camelCase → camel_case
		.toLowerCase();

	return normalized;
}

/**
 * Конвертирует любое имя в PascalCase
 */
export function toPascalCase(str: string): string {
	// Если уже PascalCase, возвращаем как есть
	if (isPascalCase(str)) {
		return str;
	}

	// Сначала нормализуем в snake_case
	const snake = toSnakeCase(str);
	
	// Затем конвертируем в PascalCase
	return snakeToPascal(snake);
}

/**
 * Проверяет, является ли имя связующей таблицей (содержит два слова, разделенных подчеркиванием)
 */
export function isJoinTable(name: string): boolean {
	const snake = toSnakeCase(name);
	const parts = snake.split('_').filter(part => part.length > 0);
	return parts.length >= 2;
}

/**
 * Разбивает имя на части (для связующих таблиц)
 */
export function splitNameParts(name: string): string[] {
	const snake = toSnakeCase(name);
	return snake.split('_').filter(part => part.length > 0);
}

/**
 * Проверяет, является ли строка snake_case
 */
export function isSnakeCase(str: string): boolean {
	return /^[a-z]+(_[a-z]+)*$/.test(str);
}

/**
 * Проверяет, является ли строка camelCase
 */
export function isCamelCase(str: string): boolean {
	return /^[a-z][a-zA-Z0-9]*$/.test(str) && !str.includes('_');
}

