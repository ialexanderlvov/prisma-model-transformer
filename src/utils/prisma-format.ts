import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Запускает prisma format для указанного файла
 */
export async function formatPrismaFile(filePath: string): Promise<void> {
	try {
		await execAsync(`npx prisma format --schema ${filePath}`);
		console.log(`✓ Форматирование завершено для: ${filePath}`);
	} catch (error: any) {
		console.error(`✗ Ошибка при форматировании ${filePath}:`);
		console.error(error.message || error);
		// Не бросаем ошибку дальше, только выводим в консоль
	}
}

