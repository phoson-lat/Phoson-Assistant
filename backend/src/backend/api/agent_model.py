from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select

from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.agent_model import UserAgentModel
from backend.models.provider_connection import ProviderConnection
from backend.schemas.agent_model import AgentModelUpdate, AgentModelView
from backend.schemas.auth import CurrentUser

router = APIRouter(prefix="/users/me/agent/model", tags=["agent model"])


def _view(selection, connection):
    return AgentModelView(provider_connection_id=connection.id, provider_connection_name=connection.name,
                          provider=connection.provider, model=selection.model,
                          reasoning_effort=selection.reasoning_effort)


@router.get("", response_model=AgentModelView)
def get_agent_model(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        row = session.execute(select(UserAgentModel, ProviderConnection).join(
            ProviderConnection, UserAgentModel.provider_connection_id == ProviderConnection.id
        ).where(UserAgentModel.user_id == user.id)).one_or_none()
        if row is None:
            raise HTTPException(status_code=404, detail="Agent model is not configured")
        return _view(*row)


@router.put("", response_model=AgentModelView)
def put_agent_model(payload: AgentModelUpdate, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        connection = session.scalar(select(ProviderConnection).where(
            ProviderConnection.id == payload.provider_connection_id,
            ProviderConnection.user_id == user.id,
        ))
        if connection is None:
            raise HTTPException(status_code=404, detail="Provider connection not found")
        selection = session.get(UserAgentModel, user.id)
        if selection is None:
            selection = UserAgentModel(user_id=user.id, provider_connection_id=connection.id, model=payload.model)
            session.add(selection)
        else:
            selection.provider_connection_id = connection.id
            selection.model = payload.model
        if "reasoning_effort" in payload.model_fields_set:
            selection.reasoning_effort = payload.reasoning_effort
        session.flush()
        return _view(selection, connection)
