import { AiProvider } from '@contexual/database';
import { BadRequestException } from '@nestjs/common';
import { ProvidersService } from './providers.service';

describe('ProvidersService model catalog', () => {
  it('returns only the public catalog contract with one default per provider', () => {
    const service = new ProvidersService(
      null as never,
      null as never,
      null as never,
    );
    const models = service.getAvailableModels();

    expect(models.length).toBeGreaterThan(0);
    for (const model of models) {
      expect(Object.keys(model).sort()).toEqual(
        ['contextWindow', 'id', 'isDefault', 'label', 'provider'].sort(),
      );
      expect(model.contextWindow).toBeGreaterThan(0);
    }

    for (const provider of Object.values(AiProvider)) {
      expect(
        models.filter(
          (model) => model.provider === provider && model.isDefault,
        ),
      ).toHaveLength(1);
    }
  });

  it('turns an unreadable stored provider key into a reconnect error', async () => {
    const prisma = {
      organizationProvider: {
        findUnique: jest.fn().mockResolvedValue({
          provider: AiProvider.OPENAI,
          apiKeyCiphertext: 'cipher',
          apiKeyIv: 'iv',
          defaultModel: 'gpt-5.6-luna',
          baseUrl: null,
        }),
      },
    };
    const encryption = {
      decrypt: jest.fn(() => {
        throw new Error('Malformed ciphertext');
      }),
    };
    const service = new ProvidersService(
      prisma as never,
      encryption as never,
      null as never,
    );

    await expect(
      service.getDecryptedKey('org', AiProvider.OPENAI),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.getDecryptedKey('org', AiProvider.OPENAI),
    ).rejects.toThrow(
      'The stored provider key could not be read. Reconnect the provider.',
    );
  });
});
