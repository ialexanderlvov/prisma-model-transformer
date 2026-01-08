import { glob } from 'glob';

/**
 * Находит все .prisma файлы в проекте
 */
export async function findPrismaFiles(rootDir: string = process.cwd()): Promise<string[]> {
	const pattern = '**/*.prisma';
	const files = await glob(pattern, {
		cwd: rootDir,
		absolute: true,
		ignore: ['**/node_modules/**', '**/dist/**', '**/build/**'],
	});
	return files;
}

