import { type Project, projectSchema } from '@llm-trace/contracts';
import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ProjectScoped } from '../auth/access.js';
import { CurrentProject, type ProjectId } from '../auth/principal.js';
import { notFound } from '../common/errors.js';
import { ProjectsRepository } from './projects.repository.js';

@ApiTags('projects')
@ProjectScoped()
@Controller('v1/project')
export class CurrentProjectController {
  constructor(private readonly projects: ProjectsRepository) {}

  @Get()
  @ApiOperation({ summary: 'Get the project that owns the API key' })
  @ApiResponse({ status: 200, standardSchema: projectSchema })
  async get(@CurrentProject() projectId: ProjectId): Promise<Project> {
    const project = await this.projects.find(projectId);
    if (project === undefined) throw notFound('Project');
    return project;
  }
}
