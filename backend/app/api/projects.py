from __future__ import annotations

from fastapi import APIRouter, Response

from app.api.deps import ServicesDep
from app.schemas.project import ProjectCreate, ProjectList, ProjectOut

router = APIRouter(prefix="/api/projects", tags=["projects"])


@router.post("", response_model=ProjectOut, status_code=201)
def create_project(body: ProjectCreate, services: ServicesDep) -> ProjectOut:
    return services.projects.create(body.name)


@router.get("", response_model=ProjectList)
def list_projects(services: ServicesDep) -> ProjectList:
    return ProjectList(projects=services.projects.list())


@router.get("/{project_id}", response_model=ProjectOut)
def get_project(project_id: str, services: ServicesDep) -> ProjectOut:
    return services.projects.get(project_id)


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: str, services: ServicesDep) -> Response:
    services.projects.delete(project_id)
    return Response(status_code=204)
