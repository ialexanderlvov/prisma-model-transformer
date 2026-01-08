import { Command } from 'commander';
import inquirer from 'inquirer';
import { findPrismaFiles } from '../utils/prisma-finder';
import { transformPrismaFile } from '../utils/prisma-transformer';
import { formatPrismaFile } from '../utils/prisma-format';
import { resolve } from 'path';

const program = new Command();

program
	.name('prisma-transform')
	.description('CLI утилита для трансформации полей Prisma моделей из snake_case в camelCase с @map')
	.version('0.1.0');

program
	.command('transform')
	.description('Трансформирует поля в Prisma файлах')
	.option('-d, --directory <dir>', 'Директория для поиска .prisma файлов', process.cwd())
	.option('-y, --yes', 'Автоматически подтверждать все действия', false)
	.option('--modelName', 'Трансформировать имена моделей в PascalCase и добавлять @@map', false)
	.action(async (options) => {
		const rootDir = resolve(options.directory);
		console.log(`🔍 Поиск .prisma файлов в: ${rootDir}`);

		const prismaFiles = await findPrismaFiles(rootDir);

		if (prismaFiles.length === 0) {
			console.log('❌ .prisma файлы не найдены');
			return;
		}

		console.log(`📁 Найдено файлов: ${prismaFiles.length}`);
		prismaFiles.forEach((file) => {
			console.log(`   - ${file}`);
		});

		let shouldProceed = options.yes;

		if (!shouldProceed) {
			const answer = await inquirer.prompt([
				{
					type: 'confirm',
					name: 'proceed',
					message: 'Продолжить трансформацию?',
					default: true,
				},
			]);
			shouldProceed = answer.proceed;
		}

		if (!shouldProceed) {
			console.log('❌ Операция отменена');
			return;
		}

		console.log('\n🔄 Начинаю трансформацию...\n');

		let transformedCount = 0;

		for (const file of prismaFiles) {
			console.log(`📝 Обработка: ${file}`);
			const wasModified = transformPrismaFile(file, options.modelName);

			if (wasModified) {
				console.log(`   ✓ Файл изменен`);
				transformedCount++;
			} else {
				console.log(`   - Изменений не требуется`);
			}
		}

		console.log(`\n✅ Трансформация завершена. Изменено файлов: ${transformedCount}`);

		if (transformedCount > 0) {
			console.log('\n🎨 Запуск prisma format...\n');

			for (const file of prismaFiles) {
				await formatPrismaFile(file);
			}

			console.log('\n✨ Все операции завершены!');
		}
	});

program.parse(process.argv);
