import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ConnectorScope } from '@contexual/database';

export class ConnectGoogleDriveDto {
  @IsEnum(ConnectorScope)
  scope!: ConnectorScope;
}

export class ConnectorFolderSelectionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  id!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name!: string;
}

export class UpdateConnectorFoldersDto {
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ConnectorFolderSelectionDto)
  folders!: ConnectorFolderSelectionDto[];
}
